import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AmbiguousElementError, ElementNotFoundError, SecurityError, ValidationError, by, type BashirPage } from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;
let uploadsDir: string;
let engine: 'chromium' | 'firefox' | 'webkit';

beforeAll(async () => {
  fx = await startFixtureServer();
  uploadsDir = mkdtempSync(join(tmpdir(), 'bw-uploads-'));
  writeFileSync(join(uploadsDir, 'a.txt'), 'alpha');
  writeFileSync(join(uploadsDir, 'b.txt'), 'beta');
  env = await createTestBw({ security: { uploads: { allowedDirs: [uploadsDir] } } });
  engine = env.bw.getConfig().browser.engine;
});

afterAll(async () => {
  await env?.cleanup();
  await fx?.close();
  rmSync(uploadsDir, { recursive: true, force: true });
});

async function open(path = '/features.html'): Promise<BashirPage> {
  return env.bw.openPage(`${fx.url}${path}`);
}

/**
 * Playwright's page video recording requires its own bundled ffmpeg (installed via
 * `pnpm exec playwright install ffmpeg`), not the system ffmpeg. When that binary is
 * absent the context fails to create a page with recordVideo. Detect it from the
 * Playwright browser cache so the video test can skip cleanly instead of failing.
 */
function hasPlaywrightFfmpeg(): boolean {
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), '.cache', 'ms-playwright'),
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
    join(homedir(), 'AppData', 'Local', 'ms-playwright'),
  ].filter((p): p is string => Boolean(p));
  for (const root of cacheRoots) {
    try {
      const entries = readdirSync(root);
      const ffmpegDir = entries.find((e) => e.startsWith('ffmpeg-'));
      if (ffmpegDir && readdirSync(join(root, ffmpegDir)).length > 0) return true;
    } catch {
      // cache directory does not exist for this platform/env
    }
  }
  return false;
}

describe('selector builder (by.*)', () => {
  it('targets elements by role, label, text and nested filters through the normal selector APIs', async () => {
    const page = await open();
    expect(await page.inputValue(by.label('Name'))).toBe('Ada');
    expect(await page.count(by.role('listitem'))).toBe(3);
    expect(await page.innerText(by.within('#items', by.text('Beta', { exact: true })))).toBe('Beta');
    expect(await page.count(by.filter('li', { hasText: 'a' }))).toBe(3);
    expect(await page.count(by.filter('li', { hasNotText: 'Gamma' }))).toBe(2);
    expect(await page.innerText(by.nth('.item', 2))).toBe('Gamma');
    await page.click(by.role('button', { name: 'Count 0' }));
    expect(await page.innerText('#counter')).toBe('Count 1');
    await expect(page.isVisible(by.role('listitem'))).rejects.toBeInstanceOf(AmbiguousElementError);
    await page.close();
  });

  it('acts on [ref=eN] markers from an AI-mode accessibility snapshot', async () => {
    const page = await open();
    const snap = await page.ariaSnapshot({ mode: 'ai' });
    const ref = /button "Count 0" \[ref=((?:f\d+)?e\d+)\]/.exec(snap)?.[1];
    expect(ref, snap).toBeTruthy();
    await page.click(by.ref(ref!));
    expect(await page.innerText('#counter')).toBe('Count 1');
    const plain = await page.ariaSnapshot();
    expect(plain).toContain('heading "Feature Playground"');
    expect(plain).not.toContain('[ref=');
    expect(await page.ariaSnapshot({ selector: '#items' })).toContain('listitem: Alpha');
    await page.close();
  });
});

describe('element state and extra actions', () => {
  it('reads visibility, enabled, editable and checked state without waiting', async () => {
    const page = await open();
    expect(await page.isVisible('h1')).toBe(true);
    expect(await page.isVisible('#hidden-note')).toBe(false);
    expect(await page.isHidden('#does-not-exist')).toBe(true);
    expect(await page.isEnabled('#name')).toBe(true);
    expect(await page.isDisabled('#locked')).toBe(true);
    expect(await page.isEditable('#readonly')).toBe(false);
    expect(await page.isChecked('#agree')).toBe(false);
    await expect(page.isChecked('#name')).rejects.toBeInstanceOf(ValidationError);
    await expect(page.isEnabled('#nope')).rejects.toBeInstanceOf(ElementNotFoundError);
    expect(await page.getAttribute('#locked', 'value')).toBe('fixed');
    expect(await page.innerHTML('#items')).toContain('<li class="item">Alpha</li>');
    expect(await page.allTextContents('.item')).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(await page.allInnerTexts('.item')).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(await page.innerText('.item', { index: 1 })).toBe('Beta');
    await expect(page.innerText('.item', { index: 5 })).rejects.toBeInstanceOf(ValidationError);
    await page.close();
  });

  it('clears, sets checked state, selects text, blurs and dispatches events', async () => {
    const page = await open();
    expect((await page.clear('#name')).success).toBe(true);
    expect(await page.inputValue('#name')).toBe('');
    await page.setChecked('#agree', true);
    expect(await page.isChecked('#agree')).toBe(true);
    await page.setChecked('#agree', true); // idempotent
    await page.setChecked('#agree', false);
    expect(await page.isChecked('#agree')).toBe(false);
    await page.fill('#name', 'Grace');
    await page.selectText('#name');
    expect(await page.evaluate(() => window.getSelection()?.toString() || (document.activeElement as HTMLInputElement).value)).toBe('Grace');
    await page.blur('#name');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).not.toBe('name');
    await page.dispatchEvent('#counter', 'click');
    expect(await page.innerText('#counter')).toBe('Count 1');
    await page.close();
  });

  it('handles native file choosers and drag-and-drop uploads within the allowed directories', async () => {
    const page = await open();
    const r = await page.chooseFiles(() => page.click('#choose').then(() => undefined), [join(uploadsDir, 'a.txt'), join(uploadsDir, 'b.txt')]);
    expect(r.success).toBe(true);
    expect(await page.innerText('#chosen')).toBe('a.txt,b.txt');
    await expect(page.chooseFiles(async () => undefined, '/etc/passwd')).rejects.toBeInstanceOf(SecurityError);
    await page.dropFiles('#drop-zone', { files: join(uploadsDir, 'a.txt') });
    expect(await page.innerText('#dropped')).toBe('a.txt');
    await page.dropFiles('#drop-zone', { data: { 'text/plain': 'dragged text' } });
    expect(await page.innerText('#dropped')).toBe('dragged text');
    await expect(page.dropFiles('#drop-zone', { files: '/etc/hostname' })).rejects.toBeInstanceOf(SecurityError);
    await page.close();
  });

  it('runs a locator handler to dismiss an overlay that blocks an action', async () => {
    const page = await open();
    let calls = 0;
    await page.addLocatorHandler('#overlay', async (p) => {
      calls++;
      await p.click('#close-overlay');
    });
    await page.click('#open-overlay');
    expect(await page.isVisible('#overlay')).toBe(true);
    await page.click('#counter');
    expect(await page.innerText('#counter')).toBe('Count 1');
    expect(calls).toBe(1);
    await page.removeLocatorHandler('#overlay');
    await page.close();
  });
});

describe('network mocking and waits', () => {
  it('serves mocked responses, falls through when a handler declines and honours `times`', async () => {
    const page = await open();
    const unmock = await page.mock('**/api/data.json', { json: { message: 'mocked' } }, { times: 1 });
    await page.click('#load-data');
    await page.waitFor({ text: 'loaded:mocked' });
    const entry = page.network.list({ urlIncludes: '/api/data.json' }).at(-1)!;
    expect(entry.mocked).toBe(true);
    expect(entry.status).toBe(200);
    // The single use is consumed: the next request reaches the fixture server (404 → JSON parse fails).
    expect(page.network.mockCount).toBe(0);
    await page.click('#load-data');
    await page.waitFor({ text: 'failed' });
    await unmock();

    const seen: string[] = [];
    await page.mock(/\/api\/data\.json$/, (req) => {
      seen.push(req.method);
      return undefined; // decline → older mocks, then the network
    });
    await page.mock('**/api/data.json', () => ({ fulfill: { status: 200, body: '{"message":"older"}', contentType: 'application/json' } }));
    await page.mock('**/api/data.json', () => undefined);
    await page.click('#load-data');
    await page.waitFor({ text: 'loaded:older' });
    expect(seen).toEqual([]); // the newest declining mock ran first, the fulfilling one answered
    await page.network.clearMocks();
    expect(page.network.mockCount).toBe(0);
    await page.close();
  });

  it('modifies request headers with continue overrides and aborts requests', async () => {
    const page = await open();
    await page.mock('**/api/echo*', () => ({ continue: { headers: { 'x-test': 'from-mock' } } }));
    const echoed = await page.evaluate(async () => (await fetch('/api/echo')).json());
    expect((echoed as { headers: Record<string, string> }).headers['x-test']).toBe('from-mock');
    await page.mock('**/api/data.json', () => ({ abort: 'failed' }));
    await page.click('#load-data');
    await page.waitFor({ text: 'failed' });
    await page.close();
  });

  it('waits for matching requests and responses and reads response bodies', async () => {
    const page = await open();
    const [resp] = await Promise.all([page.waitForResponse('**/api/echo?x=1'), page.evaluate(() => fetch('/api/echo?x=1').then((r) => r.text()))]);
    expect(resp.status).toBe(200);
    expect((await resp.json<{ query: Record<string, string> }>()).query).toEqual({ x: '1' });
    const [req] = await Promise.all([
      page.waitForRequest((u) => u.includes('/api/echo?y=2'), { method: 'POST' }),
      page.evaluate(() => fetch('/api/echo?y=2', { method: 'POST', body: 'hi' }).then((r) => r.text())),
    ]);
    expect(req.method).toBe('POST');
    await expect(page.waitForResponse('**/never', { timeout: 200 })).rejects.toThrow(/No matching response/);
    await page.close();
  });

  it('mocks WebSocket servers without opening a network connection', async () => {
    const page = await open();
    await page.mockWebSocket('ws://mock.invalid/socket', (ws) => {
      ws.onMessage((m) => ws.send(`echo:${String(m)}`));
    });
    await page.evaluate(() => (window as unknown as { openSocket(u: string): void }).openSocket('ws://mock.invalid/socket'));
    await page.waitFor({ text: 'got:echo:hello' });
    await page.close();
  });

  it('sets extra HTTP headers per page and per context', async () => {
    const ctx = await (await env.bw.local.browsers.shared()).newContext();
    await ctx.setExtraHTTPHeaders({ 'x-test': 'context' });
    const page = await ctx.newPage();
    await page.goto(`${fx.url}/features.html`);
    const read = () => page.evaluate(async () => ((await (await fetch('/api/echo')).json()) as { headers: Record<string, string> }).headers['x-test']);
    expect(await read()).toBe('context');
    await page.setExtraHTTPHeaders({ 'x-test': 'page' });
    expect(await read()).toBe('page');
    await expect(page.setExtraHTTPHeaders({ 'x-bad': 'a\r\nb' })).rejects.toBeInstanceOf(ValidationError);
    await ctx.close();
  });
});

describe('emulation, scripts and timers', () => {
  it('emulates print media, color scheme and viewport size', async () => {
    const page = await open();
    expect(await page.isVisible('#screen-only')).toBe(true);
    await page.emulateMedia({ media: 'print' });
    expect(await page.isVisible('#screen-only')).toBe(false);
    await page.emulateMedia({ media: null, colorScheme: 'dark' });
    expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
    await page.setViewport({ width: 500, height: 400 });
    expect(page.viewport()).toEqual({ width: 500, height: 400 });
    expect(await page.evaluate(() => innerWidth)).toBe(500);
    await expect(page.setViewport({ width: 0, height: 10 })).rejects.toBeInstanceOf(ValidationError);
    await page.close();
  });

  it('runs init scripts, exposes Node functions and injects tags', async () => {
    const page = await env.bw.openPage();
    await page.addInitScript((seed: number) => {
      (window as unknown as { __seed: number }).__seed = seed;
    }, 42);
    await page.exposeFunction('nodeAdd', (a: number, b: number) => a + b);
    await page.goto(`${fx.url}/features.html`);
    expect(await page.evaluate(() => (window as unknown as { __seed: number }).__seed)).toBe(42);
    expect(await page.evaluate(() => (window as unknown as { nodeAdd(a: number, b: number): Promise<number> }).nodeAdd(2, 3))).toBe(5);
    await page.addStyleTag({ content: 'h1 { visibility: hidden; }' });
    expect(await page.isVisible('h1')).toBe(false);
    await page.addScriptTag({ content: 'document.title = "Injected";' });
    expect(await page.title()).toBe('Injected');
    await expect(page.exposeFunction('bad name', () => 1)).rejects.toBeInstanceOf(ValidationError);
    await page.waitForFunction(() => document.title === 'Injected');
    await expect(page.waitForFunction(() => false, undefined, { timeout: 200 })).rejects.toThrow(/timed out/);
    await page.close();
  });

  it('controls time with the fake clock', async () => {
    const page = await env.bw.openPage();
    await page.clock.install({ time: new Date('2030-01-01T00:00:00Z') });
    await page.goto(`${fx.url}/features.html`);
    await page.evaluate(() => (window as unknown as { startTimer(): void }).startTimer());
    expect(await page.innerText('#clock-out')).toBe('waiting');
    await page.clock.fastForward('01:00');
    await page.waitFor({ text: 'fired at 2030-01-01T00:01' });
    await page.clock.setFixedTime(new Date('2031-05-05T10:00:00Z'));
    expect(await page.evaluate(() => new Date().toISOString())).toBe('2031-05-05T10:00:00.000Z');
    await page.close();
  });

  it('emulates geolocation with permission and offline mode per context', async () => {
    const ctx = await (await env.bw.local.browsers.shared()).newContext();
    const page = await ctx.newPage();
    await page.goto(`${fx.url}/features.html`);
    await ctx.grantPermissions(['geolocation'], { origin: fx.url });
    await ctx.setGeolocation({ latitude: -2.6, longitude: 29.74 });
    await page.evaluate(() => (window as unknown as { readGeo(): Promise<boolean> }).readGeo());
    expect(await page.innerText('#geo-out')).toBe('-2.6,29.74');
    await expect(ctx.setGeolocation({ latitude: 200, longitude: 0 })).rejects.toBeInstanceOf(ValidationError);
    await ctx.setOffline(true);
    await page.click('#load-data');
    await page.waitFor({ text: 'failed' });
    await ctx.setOffline(false);
    await ctx.clearPermissions();
    await ctx.close();
  });

  it('emulates devices from the descriptor list', async () => {
    const browsers = env.bw.local.browsers;
    expect(browsers.devices().length).toBeGreaterThan(50);
    const iphone = browsers.device('iPhone 13');
    expect(iphone.isMobile).toBe(true);
    expect(() => browsers.device('Nokia 3310 Turbo')).toThrow(ValidationError);
    const desktop = browsers.device('Desktop Chrome');
    const browser = await browsers.shared();
    if (engine === 'firefox') {
      await expect(browser.newContext({ device: iphone })).rejects.toBeInstanceOf(ValidationError);
    }
    const target = engine === 'firefox' ? desktop : iphone;
    const ctx = await browser.newContext({ device: target });
    const page = await ctx.newPage();
    await page.goto(`${fx.url}/features.html`);
    expect(await page.evaluate(() => innerWidth)).toBe(target.viewport.width);
    expect(await page.evaluate(() => navigator.userAgent)).toBe(target.userAgent);
    await ctx.close();
  });

  it('restores storage state into a live context', async () => {
    const ctx = await (await env.bw.local.browsers.shared()).newContext();
    await ctx.setStorageState({
      cookies: [{ name: 'restored', value: 'yes', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
      origins: [{ origin: fx.url, localStorage: [{ name: 'k', value: 'v' }] }],
    });
    const page = await ctx.newPage();
    await page.goto(`${fx.url}/features.html`);
    expect(await page.evaluate(() => document.cookie)).toContain('restored=yes');
    expect(await page.evaluate(() => localStorage.getItem('k'))).toBe('v');
    await expect(ctx.setStorageState({} as never)).rejects.toBeInstanceOf(ValidationError);
    await ctx.close();
  });
});

describe('artifacts: PDF, screenshots, traces, HAR, video, screencast, coverage', () => {
  it('prints PDFs in Chromium and refuses elsewhere', async () => {
    const page = await open();
    const out = join(env.dataDir, 'out', 'page.pdf');
    if (engine === 'chromium') {
      const pdf = await page.pdf({ path: out, format: 'A4', printBackground: true });
      expect(pdf.buffer.subarray(0, 5).toString()).toBe('%PDF-');
      expect(statSync(out).size).toBe(pdf.bytes);
    } else {
      await expect(page.pdf({ path: out })).rejects.toBeInstanceOf(ValidationError);
    }
    await page.close();
  });

  it('masks elements and hides the caret in screenshots', async () => {
    const page = await open();
    const plain = await page.screenshot({ selector: 'main' });
    const masked = await page.screenshot({ selector: 'main', mask: ['#items'], maskColor: '#00ff00', caret: 'hide' });
    expect(masked.buffer.equals(plain.buffer)).toBe(false);
    const css = await page.screenshot({ scale: 'css' });
    expect(css.width).toBe(css.viewport.width);
    await page.close();
  });

  it('records a Playwright trace and a HAR file, then replays the HAR offline', async () => {
    const browser = await env.bw.local.browsers.shared();
    const ctx = await browser.newContext();
    await ctx.tracing.start({ title: 'feature test' });
    const harPath = await ctx.har.start({ urlFilter: '**/api/echo*' });
    const page = await ctx.newPage();
    await page.goto(`${fx.url}/features.html`);
    await ctx.tracing.group('fetch');
    const live = await page.evaluate(async () => (await fetch('/api/echo?rec=1')).text());
    await ctx.tracing.groupEnd();
    const tracePath = await ctx.tracing.stop();
    expect(await ctx.har.stop()).toBe(harPath);
    expect(readFileSync(tracePath).subarray(0, 2).toString()).toBe('PK');
    const har = JSON.parse(readFileSync(harPath, 'utf8')) as { log: { entries: Array<{ request: { url: string } }> } };
    expect(har.log.entries.map((e) => e.request.url)).toEqual([`${fx.url}/api/echo?rec=1`]);
    await expect(ctx.tracing.stop()).rejects.toBeInstanceOf(ValidationError);
    await ctx.close();

    const replay = await browser.newContext();
    await replay.routeFromHAR(harPath, { url: '**/api/echo*' });
    const p2 = await replay.newPage();
    await p2.goto(`${fx.url}/features.html`);
    const before = fx.requests.filter((r) => r.path === '/api/echo').length;
    expect(await p2.evaluate(async () => (await fetch('/api/echo?rec=1')).text())).toBe(live);
    expect(fx.requests.filter((r) => r.path === '/api/echo').length).toBe(before);
    // Not in the HAR: aborted by default rather than sent to the network.
    expect(
      await p2.evaluate(async () =>
        fetch('/api/echo?rec=2').then(
          () => 'ok',
          () => 'aborted',
        ),
      ),
    ).toBe('aborted');
    await expect(replay.routeFromHAR(join(env.dataDir, 'missing.har'))).rejects.toBeInstanceOf(ValidationError);
    await replay.close();
  });

  it.skipIf(!hasPlaywrightFfmpeg())('records page video when the context asks for it', async () => {
    const dir = join(env.dataDir, 'videos');
    const ctx = await (await env.bw.local.browsers.shared()).newContext({ recordVideo: { dir, size: { width: 320, height: 240 } } });
    const page = await ctx.newPage();
    await page.goto(`${fx.url}/features.html`);
    await page.click('#counter');
    const video = page.video();
    expect(video).not.toBeNull();
    await ctx.close();
    const path = await video!.path();
    expect(path.startsWith(dir)).toBe(true);
    expect(statSync(path).size).toBeGreaterThan(0);
    const plain = await env.bw.openPage();
    expect(plain.video()).toBeNull();
    await plain.close();
  });

  it('streams screencast frames', async () => {
    const page = await open();
    const frames: number[] = [];
    await page.startScreencast({ onFrame: (f) => void frames.push(f.data.byteLength) });
    for (let i = 0; i < 5; i++) {
      await page.click('#counter');
      await page.waitFor({ time: 100 });
    }
    await page.stopScreencast();
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((n) => n > 0)).toBe(true);
    await expect(page.startScreencast({})).rejects.toBeInstanceOf(ValidationError);
    await page.close();
  });

  it('collects JS/CSS coverage and performance traces in Chromium only', async () => {
    const page = await env.bw.openPage();
    const browser = page.context.browser;
    if (engine !== 'chromium') {
      expect(page.coverage).toBeNull();
      expect(browser.supportsPerformanceTracing).toBe(false);
      await expect(browser.startPerformanceTrace()).rejects.toBeInstanceOf(ValidationError);
      await page.close();
      return;
    }
    await page.coverage!.startJSCoverage();
    await page.coverage!.startCSSCoverage();
    await page.goto(`${fx.url}/features.html`);
    const js = await page.coverage!.stopJSCoverage();
    const css = await page.coverage!.stopCSSCoverage();
    expect(js.some((e) => e.url.endsWith('/features.html') && e.functions.length > 0)).toBe(true);
    expect(css.length).toBeGreaterThan(0);

    await browser.startPerformanceTrace({ page });
    await page.click('#counter');
    const trace = await browser.stopPerformanceTrace();
    const json = JSON.parse(readFileSync(trace.path, 'utf8')) as { traceEvents: unknown[] };
    expect(json.traceEvents.length).toBeGreaterThan(0);
    await page.close();
  });
});

describe('persistent profiles', () => {
  it('keeps storage across relaunches of the same profile directory', async () => {
    const profile = join(env.dataDir, 'profile');
    const first = await env.bw.local.browsers.launchPersistent(profile);
    expect(existsSync(profile)).toBe(true);
    await expect(first.browser.newContext()).rejects.toThrow(/single context/);
    const p1 = await first.context.newPage();
    await p1.goto(`${fx.url}/features.html`);
    await p1.evaluate(() => localStorage.setItem('persisted', 'yes'));
    await first.browser.close();

    const second = await env.bw.local.browsers.launchPersistent(profile);
    const p2 = await second.browser.newPage();
    await p2.goto(`${fx.url}/features.html`);
    expect(await p2.evaluate(() => localStorage.getItem('persisted'))).toBe('yes');
    await second.browser.close();
  });

  it('recovers from a stale profile lock left by a crashed run', async () => {
    const profile = join(env.dataDir, 'stale-lock-profile');
    mkdirSync(profile, { recursive: true });
    // Simulate a crashed/killed previous run: Chromium's singleton lock points at a dead PID.
    const child = spawnSync(process.execPath, ['-e', '']);
    const deadPid = child.pid!;
    symlinkSync('host-' + deadPid, join(profile, 'SingletonLock'));
    writeFileSync(join(profile, 'SingletonCookie'), 'x');
    writeFileSync(join(profile, 'SingletonSocket'), 'x');

    // Before the fix this threw "profile is already in use"; it must now clear the stale lock
    // and launch successfully.
    const { browser, context } = await env.bw.local.browsers.launchPersistent(profile);
    const page = await context.newPage();
    await page.goto(`${fx.url}/features.html`);
    expect(page.url()).toContain('features.html');
    await browser.close();
  });
});

describe('API request client', () => {
  it('sends JSON, form and query data and keeps response cookies', async () => {
    const api = await env.bw.local.browsers.newApiRequest();
    try {
      const get = await api.get(`${fx.url}/api/echo`, { params: { q: 'wind power', n: 2 }, headers: { 'X-Test': 'yes' } });
      expect(get.ok).toBe(true);
      const g = get.json<{ method: string; query: Record<string, string>; headers: Record<string, string> }>();
      expect(g).toMatchObject({ method: 'GET', query: { q: 'wind power', n: '2' } });
      expect(g.headers['x-test']).toBe('yes');
      const post = (await api.post(`${fx.url}/api/echo`, { json: { a: 1 } })).json<{ body: string; headers: Record<string, string> }>();
      expect(post.body).toBe('{"a":1}');
      expect(post.headers['content-type']).toBe('application/json');
      const form = (await api.put(`${fx.url}/api/echo`, { form: { x: 'y z' } })).json<{ method: string; body: string }>();
      expect(form).toMatchObject({ method: 'PUT', body: 'x=y+z' });
      await api.get(`${fx.url}/api/echo?setCookie=abc`);
      const echoed = (await api.get(`${fx.url}/api/echo`)).json<{ headers: Record<string, string> }>();
      expect(echoed.headers['cookie']).toContain('fixture=abc');
      expect((await api.storageState()).cookies.some((c) => c.name === 'fixture')).toBe(true);
      await expect(api.post(`${fx.url}/api/echo`, { json: 1, data: 'x' })).rejects.toBeInstanceOf(ValidationError);
    } finally {
      await api.dispose();
    }
    await expect(api.get(`${fx.url}/api/echo`)).rejects.toBeInstanceOf(ValidationError);
  });

  it('follows redirects hop by hop under the network policy', async () => {
    const api = await env.bw.local.browsers.newApiRequest();
    try {
      const r = await api.get(`${fx.url}/redirect?to=/api/echo%3Fdone%3D1`);
      expect(r.url).toBe(`${fx.url}/api/echo?done=1`);
      expect(r.redirectChain).toHaveLength(1);
      const manual = await api.get(`${fx.url}/redirect?to=/api/echo`, { maxRedirects: 0 });
      expect(manual.status).toBe(302);
      expect(manual.headers['location']).toBe('/api/echo');
      // 303 turns POST into GET and drops the body; 307 keeps both.
      const see = (await api.post(`${fx.url}/redirect?code=303&to=/api/echo`, { data: 'payload' })).json<{ method: string; body: string }>();
      expect(see).toEqual(expect.objectContaining({ method: 'GET', body: '' }));
      const keep = (await api.post(`${fx.url}/redirect?code=307&to=/api/echo`, { data: 'payload' })).json<{ method: string; body: string }>();
      expect(keep).toEqual(expect.objectContaining({ method: 'POST', body: 'payload' }));
      // Redirects into cloud metadata and direct metadata requests are refused.
      await expect(api.get(`${fx.url}/redirect-external`)).rejects.toBeInstanceOf(SecurityError);
      await expect(api.get('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(SecurityError);
      await expect(api.get('file:///etc/passwd')).rejects.toBeInstanceOf(SecurityError);
    } finally {
      await api.dispose();
    }
  });

  it('drops credentials when a redirect changes origin', async () => {
    const api = await env.bw.local.browsers.newApiRequest();
    const other = fx.url.replace('127.0.0.1', 'localhost');
    try {
      const same = (await api.get(`${fx.url}/redirect?to=/api/echo`, { headers: { authorization: 'Bearer secret-token-123' } })).json<{
        headers: Record<string, string>;
      }>();
      expect(same.headers['authorization']).toBe('Bearer secret-token-123');
      const cross = (
        await api.get(`${fx.url}/redirect?to=${encodeURIComponent(`${other}/api/echo`)}`, { headers: { authorization: 'Bearer secret-token-123' } })
      ).json<{
        headers: Record<string, string>;
      }>();
      expect(cross.headers['authorization']).toBeUndefined();
    } finally {
      await api.dispose();
    }
  });
});

describe('workers and misc', () => {
  it('refuses page.pause() in headless mode', async () => {
    const page = await open();
    await expect(page.pause()).rejects.toBeInstanceOf(ValidationError);
    expect(page.workers()).toEqual([]);
    await page.highlight('h1');
    await page.close();
  });

  it('writes artifacts under the data directory by default', async () => {
    const ctx = await (await env.bw.local.browsers.shared()).newContext();
    await ctx.tracing.start();
    const p = await ctx.tracing.stop();
    expect(p.startsWith(join(env.dataDir, 'artifacts', 'traces'))).toBe(true);
    await ctx.close();
    mkdirSync(join(env.dataDir, 'x'), { recursive: true });
  });
});
