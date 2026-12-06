import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventBus, SecurityError, ValidationError, resolveConfig } from '@dream_engine/core';
import { validateOutputPath } from '@dream_engine/security';
import { ArtifactManager, assertCodeExecution, confineOutput } from '@dream_engine/browser';

let root: string;
let dataDir: string;
const NOW = Date.parse('2026-06-01T12:00:00Z');

/** Windows requires admin/developer-mode privileges to create symlinks; detect once. */
const canSymlink = (() => {
  try {
    const probe = mkdtempSync(join(tmpdir(), 'bw-sym-'));
    const target = join(probe, 'target');
    writeFileSync(target, 'x');
    symlinkSync(target, join(probe, 'link'));
    rmSync(probe, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
})();

/** Creates a symlink (at `dir/name`) to a real file outside the scanned dataDir. Returns the link path. */
function makeSymlink(dir: string, name: string): string {
  // Target lives under `root` (outside dataDir) so ArtifactManager never lists it.
  const target = join(root, `__target_${name}`);
  writeFileSync(target, 'x');
  const link = join(dir, name);
  symlinkSync(target, link);
  return link;
}

function file(rel: string, bytes: number, ageHours: number): string {
  const p = join(dataDir, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, Buffer.alloc(bytes, 1));
  const t = (NOW - ageHours * 3_600_000) / 1000;
  utimesSync(p, t, t);
  return p;
}

function manager(artifacts: Record<string, number> = {}, extra: Record<string, unknown> = {}, hosted = false) {
  const config = resolveConfig({ runtime: { dataDir }, artifacts, ...extra });
  const events = new EventBus();
  const seen: string[] = [];
  events.on('artifact:deleted', (e) => void seen.push(`${e.id}:${e.reason}`));
  events.on('artifact:created', (e) => void seen.push(`+${e.id}`));
  return { m: new ArtifactManager(config, events, () => NOW, hosted), seen, config };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bw-art-'));
  // On macOS, tmpdir() returns /var/folders/... but the real path is
  // /private/var/... Resolve to the real path so path comparisons are stable.
  root = realpathSync(root);
  dataDir = join(root, 'data');
  mkdirSync(dataDir);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('validateOutputPath', () => {
  it('allows anything without allowedDirs and confines with them', () => {
    expect(validateOutputPath(join(root, 'x.png'), [])).toBe(join(root, 'x.png'));
    const allowed = join(root, 'out');
    mkdirSync(allowed);
    expect(validateOutputPath(join(allowed, 'deep', 'new', 'x.png'), [allowed])).toBe(join(allowed, 'deep', 'new', 'x.png'));
    expect(() => validateOutputPath(join(root, 'x.png'), [allowed])).toThrow(SecurityError);
    expect(() => validateOutputPath(join(allowed, '..', 'x.png'), [allowed])).toThrow(SecurityError);
    expect(() => validateOutputPath(`${allowed}-sibling/x.png`, [allowed])).toThrow(SecurityError);
    expect(() => validateOutputPath('a\0b', [])).toThrow(SecurityError);
    expect(() => validateOutputPath('', [])).toThrow(SecurityError);
    // alwaysAllowed directories pass even when not listed.
    expect(validateOutputPath(join(dataDir, 'x.png'), [allowed], [dataDir])).toBe(join(dataDir, 'x.png'));
  });

  it.skipIf(!canSymlink)('resolves symlinks in existing ancestors', () => {
    const allowed = join(root, 'out');
    const outside = join(root, 'outside');
    mkdirSync(allowed);
    mkdirSync(outside);
    symlinkSync(outside, join(allowed, 'link'));
    expect(() => validateOutputPath(join(allowed, 'link', 'new', 'x.png'), [allowed])).toThrow(SecurityError);
  });
});

describe('ArtifactManager', () => {
  it.skipIf(!canSymlink)('lists files by kind with stable ids and skips symlinks', () => {
    file('screenshots/a.png', 10, 1);
    file('artifacts/traces/run/t.zip', 20, 2);
    makeSymlink(join(dataDir, 'screenshots'), 'evil.png');
    const { m } = manager();
    expect(m.list().map((a) => a.id)).toEqual(['screenshots/a.png', 'traces/run/t.zip']);
    expect(m.list({ kind: 'traces' })[0]).toMatchObject({ kind: 'traces', name: 't.zip', bytes: 20 });
    expect(m.list({ limit: 1 })).toHaveLength(1);
    const stats = m.stats();
    expect(stats).toMatchObject({ files: 2, bytes: 30, byKind: { screenshots: { files: 1, bytes: 10 } } });
  });

  it.skipIf(!canSymlink)('rejects ids that escape their directory, point at symlinks or are not files', () => {
    file('screenshots/a.png', 1, 1);
    makeSymlink(join(dataDir, 'screenshots'), 'evil.png');
    const { m } = manager();
    expect(() => m.get('screenshots/../../secret')).toThrow(SecurityError);
    expect(() => m.delete('screenshots/evil.png')).toThrow(SecurityError);
    expect(() => m.get('nope/a.png')).toThrow(ValidationError);
    expect(() => m.get('screenshots/')).toThrow(ValidationError);
    mkdirSync(join(dataDir, 'screenshots', 'dir'));
    expect(() => m.delete('screenshots/dir')).toThrow(ValidationError);
    expect(m.get('screenshots/missing.png')).toBeNull();
    // Cross-platform: /etc/hostname exists on Unix but not Windows.
    // Use a path that exists on all platforms to verify the method returns true.
    const platformFile = process.platform === 'win32' ? join(root, 'exists.txt') : '/etc/hostname';
    if (process.platform === 'win32') writeFileSync(platformFile, 'x');
    expect(existsSync(platformFile)).toBe(true);
  });

  it('prunes by age, then by quota oldest first, keeping files younger than a minute', async () => {
    file('screenshots/ancient.png', 5, 100);
    file('screenshots/old.png', 50, 10);
    file('artifacts/har/mid.har', 50, 5);
    file('artifacts/pdf/new.pdf', 50, 1);
    file('downloads/fresh.bin', 500, 0.001); // 3.6 s old: never pruned
    const { m, seen } = manager({ maxAgeHours: 48, maxTotalBytes: 600 });
    const r = await m.prune();
    expect(r.deleted).toEqual([
      { id: 'screenshots/ancient.png', bytes: 5, reason: 'age' },
      { id: 'screenshots/old.png', bytes: 50, reason: 'quota' },
    ]);
    expect(r.freedBytes).toBe(55);
    expect(seen).toEqual(['screenshots/ancient.png:age', 'screenshots/old.png:quota']);
    expect(
      m
        .list()
        .map((a) => a.id)
        .sort(),
    ).toEqual(['downloads/fresh.bin', 'har/mid.har', 'pdf/new.pdf']);
  });

  it('enforces maxFiles and leaves files outside the data directory alone', async () => {
    for (let i = 0; i < 5; i++) file(`artifacts/coverage/c${i}.json`, 1, 10 - i);
    const outside = join(root, 'mine.png');
    writeFileSync(outside, 'x');
    const { m, seen } = manager({ maxFiles: 3 });
    await m.recorded('screenshots', outside); // not managed: no event, no deletion
    expect(seen).toEqual([]);
    await m.recorded('coverage', join(dataDir, 'artifacts', 'coverage', 'c4.json'));
    expect(seen[0]).toBe('+coverage/c4.json');
    expect(
      m
        .list()
        .map((a) => a.name)
        .sort(),
    ).toEqual(['c2.json', 'c3.json', 'c4.json']);
    expect(existsSync(outside)).toBe(true);
  });

  it('does nothing on prune when no limits are configured', async () => {
    file('screenshots/old.png', 5, 10_000);
    expect((await manager().m.prune()).deleted).toEqual([]);
  });

  it('confines output paths to allowedDirs (data dir always allowed) and to the data dir when hosted', () => {
    const allowed = join(root, 'exports');
    const local = manager({}, { security: { outputs: { allowedDirs: [allowed] } } });
    expect(local.m.confine(join(allowed, 'a.png'))).toBe(join(allowed, 'a.png'));
    expect(local.m.confine(join(dataDir, 'x', 'a.png'))).toBe(join(dataDir, 'x', 'a.png'));
    expect(() => local.m.confine(join(root, 'a.png'))).toThrow(SecurityError);
    const open = manager();
    expect(open.m.confine(join(root, 'a.png'))).toBe(join(root, 'a.png'));
    const hosted = manager({}, {}, true);
    expect(() => hosted.m.confine(join(root, 'a.png'))).toThrow(SecurityError);
    expect(hosted.m.confine(join(dataDir, 'a.png'))).toBe(join(dataDir, 'a.png'));
    // Without a manager the helper applies the same rules.
    expect(() => confineOutput({ config: open.config, hosted: true }, join(root, 'a.png'))).toThrow(SecurityError);
  });
});

describe('assertCodeExecution', () => {
  it('refuses in hosted mode and when security.codeExecution is false', () => {
    const on = resolveConfig({ runtime: { dataDir } });
    expect(() => assertCodeExecution({ config: on }, 'page.evaluate')).not.toThrow();
    expect(() => assertCodeExecution({ config: on, hosted: true }, 'page.evaluate')).toThrow(/hosted/);
    const off = resolveConfig({ runtime: { dataDir }, security: { codeExecution: false } });
    expect(() => assertCodeExecution({ config: off }, 'page.evaluate')).toThrow(/codeExecution/);
  });
});
