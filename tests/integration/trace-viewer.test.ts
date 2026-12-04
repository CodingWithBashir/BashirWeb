import { deflateRawSync } from 'node:zlib';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTraceViewer } from '../../packages/bashirweb/src/trace-viewer.js';

let root: string;
let tracePath: string;
let viewer: Awaited<ReturnType<typeof startTraceViewer>>;

/** Builds a minimal deflate ZIP archive from a name → content map. */
function buildZip(files: Record<string, string | Buffer>): Buffer {
  const entries: Array<{ name: string; data: Buffer }> = [];
  for (const [name, content] of Object.entries(files)) {
    entries.push({ name, data: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8') });
  }
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, compressed);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(Buffer.concat(central).length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, Buffer.concat(central), eocd]);
}

const TRACE = [
  '{"version":10,"type":"context-options","browserName":"chromium","playwrightVersion":"1.65.2","sdkLanguage":"javascript","wallTime":1000,"options":{}}',
  '{"type":"before","callId":"c1","startTime":10,"class":"Frame","method":"goto","params":{"url":"about:blank"}}',
  '{"type":"after","callId":"c1","endTime":50,"result":{}}',
  '{"type":"screencast-frame","pageId":"p1","file":"screencast/f0.jpeg","width":800,"height":600,"timestamp":30}',
].join('\n');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'trace-viewer-'));
  tracePath = join(root, 'trace.zip');
  writeFileSync(
    tracePath,
    buildZip({
      'trace.trace': TRACE,
      'trace.network': '',
      'screencast/f0.jpeg': Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    }),
  );
  viewer = await startTraceViewer(tracePath, { port: 0 });
});

afterEach(async () => {
  await viewer.close();
  rmSync(root, { recursive: true, force: true });
});

describe('trace viewer', () => {
  it('serves the HTML viewer at /', async () => {
    const res = await fetch(viewer.url);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('BashirWeb Trace Viewer');
    expect(html).toContain('/api/trace');
  });

  it('serves the parsed trace model as JSON', async () => {
    const res = await fetch(`${viewer.url}/api/trace`);
    expect(res.status).toBe(200);
    const model = (await res.json()) as { browserName: string; actions: unknown[]; frames: unknown[] };
    expect(model.browserName).toBe('chromium');
    expect(model.actions).toHaveLength(1);
    expect(model.frames).toHaveLength(1);
  });

  it('serves screencast frames as JPEG', async () => {
    const res = await fetch(`${viewer.url}/frames/0`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    const body = Buffer.from(await res.arrayBuffer());
    expect(body[0]).toBe(0xff);
    expect(body[1]).toBe(0xd8);
  });

  it('returns 404 for unknown frame indices', async () => {
    const res = await fetch(`${viewer.url}/frames/99`);
    expect(res.status).toBe(404);
  });

  it('returns 404 for unknown routes', async () => {
    const res = await fetch(`${viewer.url}/nope`);
    expect(res.status).toBe(404);
  });
});
