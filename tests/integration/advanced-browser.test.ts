import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalRuntime, SecurityError, ValidationError, resolveConfig, type BashirPage } from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;
let engine: 'chromium' | 'firefox' | 'webkit';
let tmp: string;

beforeAll(async () => {
  fx = await startFixtureServer();
  tmp = mkdtempSync(join(tmpdir(), 'bw-adv-'));
  env = await createTestBw();
  engine = env.bw.getConfig().browser.engine;
});

afterAll(async () => {
  await env?.cleanup();
  await fx?.close();
  rmSync(tmp, { recursive: true, force: true });
});

const localhostUrl = (path: string) => `${fx.url.replace('127.0.0.1', 'localhost')}${path}`;

describe('web storage, IndexedDB storage state and WebAuthn credentials', () => {
  it('reads and writes localStorage and sessionStorage of the current origin', async () => {
    const page = await env.bw.openPage(`${fx.url}/features.html`);
    await page.localStorage.setItem('token', 'abc');
    await page.localStorage.setItem('theme', 'dark');
    expect(await page.localStorage.getItem('token')).toBe('abc');
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
    expect((await page.localStorage.items()).map((i) => i.name).sort()).toEqual(['theme', 'token']);
    await page.localStorage.removeItem('token');
    expect(await page.localStorage.getItem('token')).toBeNull();
    await page.sessionStorage.setItem('step', '2');
    expect(await page.evaluate(() => sessionStorage.getItem('step'))).toBe('2');
    await page.localStorage.clear();
    expect(await page.localStorage.items()).toEqual([]);
    await expect(page.localStorage.setItem('k', 1 as unknown as string)).rejects.toBeInstanceOf(ValidationError);
    await page.close();
  });

  it('captures and restores IndexedDB with storageState({ indexedDB: true })', async () => {
    const page = await env.bw.openPage(`${fx.url}/features.html`);
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('notes', 1);
          req.onupgradeneeded = () => req.result.createObjectStore('items', { keyPath: 'id' });
          req.onsuccess = () => {
            const tx = req.result.transaction('items', 'readwrite');
            tx.objectStore('items').put({ id: 1, text: 'remember the milk' });
            tx.oncomplete = () => {
              req.result.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        }),
    );
    const plain = await page.context.storageState();
    expect(plain.origins.every((o) => o.indexedDB === undefined)).toBe(true);
    const state = await page.context.storageState({ indexedDB: true });
    const origin = state.origins.find((o) => fx.url.startsWith(o.origin));
    expect(origin?.indexedDB?.length).toBe(1);
    const file = join(env.dataDir, 'artifacts', 'storage', 'idb.json');
    await page.context.saveStorageState(file, { indexedDB: true });
    expect(existsSync(file)).toBe(true);
    await page.close();

    const browser = await env.bw.local.browsers.shared();
    const ctx = await browser.newContext({ storageState: state });
    const restored = await ctx.newPage();
    await restored.goto(`${fx.url}/features.html`);
    const text = await restored.evaluate(
      () =>
        new Promise<string>((resolve, reject) => {
          const req = indexedDB.open('notes');
          req.onsuccess = () => {
            const get = req.result.transaction('items').objectStore('items').get(1);
            get.onsuccess = () => resolve((get.result as { text: string }).text);
            get.onerror = () => reject(get.error);
          };
          req.onerror = () => reject(req.error);
        }),
    );
    expect(text).toBe('remember the milk');
    await ctx.close();
  });

  it('seeds and reads virtual WebAuthn credentials and answers navigator.credentials.get()', async () => {
    const browser = await env.bw.local.browsers.shared();
    const ctx = await browser.newContext();
    await ctx.credentials.install();
    const cred = await ctx.credentials.create('localhost');
    expect(cred).toMatchObject({ rpId: 'localhost', signCount: expect.any(Number) });
    expect(cred.privateKey.length).toBeGreaterThan(20);
    expect((await ctx.credentials.get({ rpId: 'localhost' })).map((c) => c.id)).toEqual([cred.id]);
    await expect(ctx.credentials.create('not a host/')).rejects.toBeInstanceOf(ValidationError);

    const page = await ctx.newPage();
    await page.goto(localhostUrl('/features.html'));
    const id = await page.evaluate(async () => {
      const assertion = (await navigator.credentials.get({
        publicKey: { challenge: new Uint8Array(32), rpId: 'localhost', userVerification: 'preferred' },
      })) as PublicKeyCredential | null;
      return assertion?.id ?? null;
    });
    expect(id).toBe(cred.id);
    await ctx.credentials.delete(cred.id);
    expect(await ctx.credentials.get()).toEqual([]);
    await ctx.close();
  });
});

describe('screenshots', () => {
  it('masks BashirWeb locators in element screenshots', async () => {
    const page = await env.bw.openPage(`${fx.url}/features.html`);
    const target = page.locator('body');
    const plain = await target.screenshot();
    const masked = await target.screenshot({ mask: [page.locator('h1')], maskColor: '#ff00ff' });
    expect(masked.equals(plain)).toBe(false);
    const { decodePng } = await import('bashirweb');
    const img = decodePng(masked);
    let magenta = 0;
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i] === 255 && img.data[i + 1] === 0 && img.data[i + 2] === 255) magenta++;
    expect(magenta).toBeGreaterThan(100);
    // Engine-side path writes are not possible: the adapter drops `path`.
    const untyped = { path: join(tmp, 'engine.png') } as Record<string, unknown>;
    await target.screenshot(untyped);
    expect(existsSync(join(tmp, 'engine.png'))).toBe(false);
    await page.close();
  });
});

describe('service workers', () => {
  it('lists service workers and emits serviceworker on Chromium', async () => {
    const page = await env.bw.openPage('about:blank');
    if (engine !== 'chromium') {
      expect(page.context.serviceWorkers()).toEqual([]);
      await page.close();
      return;
    }
    const sw = page.context.waitForEvent('serviceworker');
    await page.goto(localhostUrl('/sw.html'));
    expect((await sw).url).toContain('/sw.js');
    expect(page.context.serviceWorkers().map((w) => w.url)).toEqual([expect.stringContaining('/sw.js')]);
    await page.close();
  });
});

describe('output path confinement (security.outputs.allowedDirs)', () => {
  it('confines screenshot, PDF, trace, storage-state and download paths and blocks symlink escapes', async () => {
    const allowed = join(tmp, 'allowed');
    const outside = join(tmp, 'outside');
    mkdirSync(allowed, { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(allowed, 'escape'));
    const strict = await createTestBw({ security: { outputs: { allowedDirs: [allowed] } } });
    try {
      const page = await strict.bw.openPage(`${fx.url}/features.html`);
      await expect(page.screenshot({ path: join(outside, 'a.png') })).rejects.toBeInstanceOf(SecurityError);
      await expect(page.screenshot({ path: join(allowed, 'escape', 'a.png') })).rejects.toBeInstanceOf(SecurityError);
      await expect(page.screenshot({ path: join(allowed, '..', 'outside', 'b.png') })).rejects.toBeInstanceOf(SecurityError);
      const ok = await page.screenshot({ path: join(allowed, 'shots', 'ok.png') });
      expect(existsSync(ok.path!)).toBe(true);
      // The data directory is always allowed.
      await page.screenshot({ path: join(strict.dataDir, 'screenshots', 'inside.png') });
      await expect(page.context.saveStorageState(join(outside, 'state.json'))).rejects.toBeInstanceOf(SecurityError);
      await expect(page.context.tracing.start({ path: join(outside, 't.zip') })).rejects.toBeInstanceOf(SecurityError);
      if (engine === 'chromium') await expect(page.pdf({ path: join(outside, 'p.pdf') })).rejects.toBeInstanceOf(SecurityError);
      expect(existsSync(join(outside, 'a.png'))).toBe(false);
      await page.close();
    } finally {
      await strict.cleanup();
    }
  });
});

describe('code execution gate (security.codeExecution)', () => {
  it('refuses caller code in the page while BashirWeb features keep working', async () => {
    const gated = await createTestBw({ security: { codeExecution: false } });
    try {
      const page: BashirPage = await gated.bw.openPage(`${fx.url}/features.html`);
      await expect(page.evaluate(() => 1)).rejects.toBeInstanceOf(SecurityError);
      await expect(page.addInitScript(() => undefined)).rejects.toBeInstanceOf(SecurityError);
      await expect(page.exposeFunction('f', () => 1)).rejects.toBeInstanceOf(SecurityError);
      await expect(page.addScriptTag({ content: 'window.x = 1' })).rejects.toBeInstanceOf(SecurityError);
      await expect(page.waitForFunction(() => true)).rejects.toBeInstanceOf(SecurityError);
      await expect(page.locator('#name').evaluate((el) => el.id, null)).rejects.toBeInstanceOf(SecurityError);
      await expect(page.mainFrame().evaluate(() => 1)).rejects.toBeInstanceOf(SecurityError);
      await expect(page.context.addInitScript(() => undefined)).rejects.toBeInstanceOf(SecurityError);
      await expect(page.context.exposeFunction('g', () => 1)).rejects.toBeInstanceOf(SecurityError);
      // Built-in features use internal evaluation and are unaffected.
      await page.getByRole('button', { name: 'Count 0' }).click();
      expect(await page.locator('#counter').textContent()).toBe('Count 1');
      expect((await page.inspect()).elements.length).toBeGreaterThan(3);
      expect(await page.extract({ format: 'text' })).toContain('Feature Playground');
      expect(await page.localStorage.items()).toEqual([]);
      await page.close();
    } finally {
      await gated.cleanup();
    }
  });
});

describe('hosted runtime', () => {
  it('never runs caller code and confines outputs to the data directory', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'bw-hosted-'));
    const config = resolveConfig({
      runtime: { dataDir },
      logging: { level: 'silent' },
      server: { allowPrivateNetwork: true },
      browser: { executablePath: env.bw.getConfig().browser.executablePath, engine },
    });
    const runtime = new LocalRuntime({ config, hosted: true });
    try {
      const page = await runtime.openPage(`${fx.url}/features.html`);
      await expect(page.evaluate(() => 1)).rejects.toThrow(/hosted/);
      await expect(page.context.addInitScript(() => undefined)).rejects.toBeInstanceOf(SecurityError);
      await expect(page.screenshot({ path: join(tmp, 'hosted.png') })).rejects.toBeInstanceOf(SecurityError);
      const shot = await page.screenshot({ path: join(dataDir, 'screenshots', 'ok.png') });
      expect(runtime.services.artifacts?.get('screenshots/ok.png')?.path).toBe(shot.path);
      // Internal features still work.
      expect(await page.extract({ format: 'text' })).toContain('Feature Playground');
    } finally {
      await runtime.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('artifact manager', () => {
  it('lists, deletes and prunes artifacts written by BashirWeb', async () => {
    const managed = await createTestBw({ artifacts: { maxFiles: 2 } });
    try {
      const page = await managed.bw.openPage(`${fx.url}/features.html`);
      const shot = await page.screenshot({ path: join(managed.dataDir, 'screenshots', 'one.png') });
      const a = managed.bw.artifacts;
      const listed = a.list({ kind: 'screenshots' });
      expect(listed.map((x) => x.id)).toContain('screenshots/one.png');
      expect(a.get('screenshots/one.png')?.bytes).toBeGreaterThan(100);
      expect(a.stats().byKind.screenshots.files).toBeGreaterThanOrEqual(1);
      expect(() => a.get('screenshots/../../etc/passwd')).toThrow(SecurityError);
      expect(() => a.list({ kind: '../..' as never })).toThrow(ValidationError);
      // Old files beyond the quota are pruned oldest first; fresh files (< 1 minute) are kept.
      const dir = join(managed.dataDir, 'artifacts', 'traces');
      mkdirSync(dir, { recursive: true });
      const { utimesSync } = await import('node:fs');
      for (const [i, name] of ['old1.zip', 'old2.zip', 'old3.zip'].entries()) {
        writeFileSync(join(dir, name), 'x'.repeat(10));
        const t = (Date.now() - (10 - i) * 3_600_000) / 1000;
        utimesSync(join(dir, name), t, t);
      }
      const pruned = await a.prune();
      // Four files, maxFiles 2: the two oldest go.
      expect(pruned.deleted.map((d) => d.id)).toEqual(['traces/old1.zip', 'traces/old2.zip']);
      expect(pruned.deleted.every((d) => d.reason === 'quota')).toBe(true);
      expect(existsSync(join(dir, 'old3.zip'))).toBe(true);
      expect(existsSync(shot.path!)).toBe(true);
      // Age-based retention, applied at startup by a runtime configured with maxAgeHours.
      const events: string[] = [];
      const aged = await createTestBw({ runtime: { dataDir: managed.dataDir }, artifacts: { maxAgeHours: 1 } });
      try {
        await expect.poll(() => existsSync(join(dir, 'old3.zip'))).toBe(false);
        aged.bw.events.on('artifact:deleted', (e) => void events.push(`${e.id}:${e.reason}`));
        writeFileSync(join(dir, 'old4.zip'), 'y');
        const t = (Date.now() - 2 * 3_600_000) / 1000;
        utimesSync(join(dir, 'old4.zip'), t, t);
        const r = await aged.bw.artifacts.prune();
        expect(r.deleted).toEqual([{ id: 'traces/old4.zip', bytes: 1, reason: 'age' }]);
        expect(events).toEqual(['traces/old4.zip:age']);
      } finally {
        await aged.bw.shutdown();
      }
      expect(a.delete('screenshots/one.png')).toBe(true);
      expect(a.delete('screenshots/one.png')).toBe(false);
      await page.close();
    } finally {
      await managed.cleanup();
    }
  });
});
