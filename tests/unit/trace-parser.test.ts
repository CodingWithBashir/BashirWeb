import { deflateRawSync } from 'node:zlib';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseTrace, readZip, type TraceModel } from '@dream_engine/browser';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'trace-parser-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Builds a minimal ZIP archive (deflate) from a name → content map. */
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
    local.writeUInt16LE(20, 4); // version
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(8, 8); // method: deflate
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0, 12); // mod date
    local.writeUInt32LE(0, 14); // CRC32 (parser does not verify)
    local.writeUInt32LE(compressed.length, 18); // compressed size
    local.writeUInt32LE(data.length, 22); // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra len
    chunks.push(local, nameBuf, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(0, 16); // CRC32
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

function writeTrace(files: Record<string, string | Buffer>): string {
  const path = join(root, 'trace.zip');
  writeFileSync(path, buildZip(files));
  return path;
}

const SAMPLE_TRACE = `{"version":10,"type":"context-options","origin":"library","browserName":"chromium","playwrightVersion":"1.65.2","sdkLanguage":"javascript","wallTime":1796307556973,"options":{"viewport":{"width":1280,"height":800}}}
{"type":"before","callId":"c1@1","startTime":100,"class":"Frame","method":"goto","params":{"url":"about:blank"}}
{"type":"log","callId":"c1@1","time":150,"message":"navigating"}
{"type":"after","callId":"c1@1","endTime":200,"result":{}}
{"type":"before","callId":"c2@2","startTime":300,"class":"Page","method":"click","params":{"selector":"#b"}}
{"type":"screencast-frame","pageId":"page@x","file":"screencast/frame-0.jpeg","width":1280,"height":800,"timestamp":350}
{"type":"after","callId":"c2@2","endTime":500,"result":{}}
{"type":"frame-snapshot","snapshot":{"callId":"c2@2","phase":"before","frameId":"frame@1","frameUrl":"about:blank","isMainFrame":true,"timestamp":340}}
`;

describe('trace parser', () => {
  it('reads a ZIP archive and lists its entries', () => {
    const path = writeTrace({ 'trace.trace': SAMPLE_TRACE, 'trace.network': '' });
    const files = readZip(path);
    expect(files.has('trace.trace')).toBe(true);
    expect(files.has('trace.network')).toBe(true);
  });

  it('parses the trace model from a valid archive', () => {
    const path = writeTrace({
      'trace.trace': SAMPLE_TRACE,
      'trace.network': '',
      'screencast/frame-0.jpeg': Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    });
    const model = parseTrace(path);
    expect(model.browserName).toBe('chromium');
    expect(model.playwrightVersion).toBe('1.65.2');
    expect(model.sdkLanguage).toBe('javascript');
    expect(model.version).toBe(10);
    expect(model.options.viewport).toEqual({ width: 1280, height: 800 });
  });

  it('matches before/after pairs into actions with durations', () => {
    const path = writeTrace({ 'trace.trace': SAMPLE_TRACE, 'trace.network': '' });
    const model = parseTrace(path);
    expect(model.actions).toHaveLength(2);
    const [goto, click] = model.actions;
    expect(goto!.class).toBe('Frame');
    expect(goto!.method).toBe('goto');
    expect(goto!.params.url).toBe('about:blank');
    expect(goto!.startTime).toBe(100);
    expect(goto!.endTime).toBe(200);
    expect(goto!.duration).toBe(100);
    expect(click!.class).toBe('Page');
    expect(click!.method).toBe('click');
    expect(click!.duration).toBe(200);
  });

  it('collects logs, screencast frames and snapshots', () => {
    const path = writeTrace({ 'trace.trace': SAMPLE_TRACE, 'trace.network': '' });
    const model = parseTrace(path);
    expect(model.logs).toHaveLength(1);
    expect(model.logs[0]!.message).toContain('navigating');
    expect(model.frames).toHaveLength(1);
    expect(model.frames[0]!.file).toBe('screencast/frame-0.jpeg');
    expect(model.frames[0]!.index).toBe(0);
    expect(model.snapshots).toHaveLength(1);
    expect(model.snapshots[0]!.phase).toBe('before');
    expect(model.snapshots[0]!.isMainFrame).toBe(true);
  });

  it('computes the trace duration from the last action', () => {
    const path = writeTrace({ 'trace.trace': SAMPLE_TRACE, 'trace.network': '' });
    const model = parseTrace(path);
    expect(model.duration).toBe(500);
  });

  it('parses network events when present', () => {
    const network = [
      { time: 100, type: 'request', url: 'https://example.com/', method: 'GET' },
      { time: 200, type: 'response', url: 'https://example.com/', status: 200 },
    ]
      .map((e) => JSON.stringify(e))
      .join('\n');
    const path = writeTrace({ 'trace.trace': SAMPLE_TRACE, 'trace.network': network });
    const model = parseTrace(path);
    expect(model.network).toHaveLength(2);
    expect(model.network[1]!.status).toBe(200);
  });

  it('throws a descriptive error when trace.trace is missing', () => {
    const path = writeTrace({ 'other.txt': 'not a trace' });
    expect(() => parseTrace(path)).toThrow(/trace\.trace/);
  });

  it('throws when the file is not a ZIP archive', () => {
    const path = join(root, 'bad.zip');
    writeFileSync(path, 'this is not a zip file at all');
    expect(() => parseTrace(path)).toThrow(/ZIP/);
  });

  it('tolerates an empty or malformed trace gracefully', () => {
    const path = writeTrace({ 'trace.trace': '', 'trace.network': '' });
    const model: TraceModel = parseTrace(path);
    expect(model.actions).toEqual([]);
    expect(model.frames).toEqual([]);
    expect(model.duration).toBe(0);
  });
});
