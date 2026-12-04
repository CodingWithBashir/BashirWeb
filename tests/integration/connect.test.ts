import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NetworkPolicy, PlaywrightEngineAdapter, SecurityError, SessionError } from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;
let chrome: ChildProcess | null = null;
let profile: string;
let cdpUrl = '';

// The fallback binary (tests/setup.ts) or Playwright's managed Chromium. In CI a missing browser is a failure, not a skip.
const executable = process.env.BASHIRWEB_CHROMIUM_PATH ?? new PlaywrightEngineAdapter().executablePath('chromium');
if (!executable && process.env.CI) throw new Error('No Chromium found for the CDP connect test (run `bashirweb browser install chromium`)');

beforeAll(async () => {
  fx = await startFixtureServer();
  env = await createTestBw();
  if (!executable) return;
  // An independently started Chromium exposing the DevTools protocol (what `connect()` targets).
  profile = mkdtempSync(join(tmpdir(), 'bw-cdp-'));
  chrome = spawn(executable, ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  cdpUrl = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error(`Chromium did not expose DevTools: ${buf}`)), 20_000);
    chrome!.stderr!.on('data', (d: Buffer) => {
      buf += d.toString();
      const m = /DevTools listening on ws:\/\/([^/\s]+)\//.exec(buf);
      if (m) {
        clearTimeout(t);
        resolve(`http://${m[1]}`);
      }
    });
  });
});

afterAll(async () => {
  await env?.cleanup();
  chrome?.kill('SIGKILL');
  if (profile) rmSync(profile, { recursive: true, force: true });
  await fx?.close();
});

describe('connecting to an existing browser', () => {
  it.skipIf(!executable)('drives a CDP-connected Chromium and enforces the network policy per request', async () => {
    const browser = await env.bw.connect(cdpUrl);
    expect(browser.proxied).toBe(false);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${fx.url}/forms.html`);
    expect(await page.title()).toBe('Forms fixture');
    await page.smart.fill('Email address', 'connected@example.com');
    expect((await page.smart.find('Email address')).value).toBe('connected@example.com');

    // The connected browser is not behind the egress proxy: requests are checked by interception instead.
    const outcome = await page.adapter.evaluate(
      () =>
        fetch('http://169.254.169.254/latest/meta-data/', { mode: 'no-cors' }).then(
          () => 'loaded',
          () => 'blocked',
        ),
      undefined,
    );
    expect(outcome).toBe('blocked');
    const entry = page.network.list({ urlIncludes: '169.254.169.254' })[0];
    expect(entry?.blocked).toBe(true);
    expect(entry?.blockedReason).toMatch(/request interception/);

    // Hostnames are resolved before the request is allowed: a public-looking name pointing into a
    // private range is refused, for fetch() and for WebSockets.
    await page.network.enforcePolicy(
      new NetworkPolicy({
        allowLocalhost: true,
        allowPrivateNetwork: false,
        resolver: async (host) => [{ address: host === 'intranet.bw-test' ? '10.0.0.5' : '127.0.0.1', family: 4 }],
      }),
    );
    const viaDns = await page.adapter.evaluate(
      () =>
        fetch('http://intranet.bw-test/admin', { mode: 'no-cors' }).then(
          () => 'loaded',
          () => 'blocked',
        ),
      undefined,
    );
    expect(viaDns).toBe('blocked');
    expect(page.network.list({ urlIncludes: 'intranet.bw-test/admin' })[0]?.blockedReason).toMatch(/private|10\.0\.0\.5/);
    const wsClose = await page.adapter.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const ws = new WebSocket('ws://intranet.bw-test/socket');
          ws.onclose = (e) => resolve(e.code);
        }),
      undefined,
    );
    expect(wsClose).toBe(1008);
    const wsEntry = page.network.list({ resourceType: 'websocket' })[0];
    expect(wsEntry?.blocked).toBe(true);
    // Allowed traffic still flows after the policy change.
    await page.goto(`${fx.url}/table.html`);
    expect(await page.title()).toBe('Table fixture');

    // Requests served by a service worker skip interception, so service workers stay blocked here.
    await expect(browser.newContext({ serviceWorkers: 'allow' })).rejects.toBeInstanceOf(SecurityError);
    await page.goto(`${fx.url.replace('127.0.0.1', 'localhost')}/sw.html`);
    await new Promise((r) => setTimeout(r, 300));
    // Playwright stubs register() in block mode: nothing is fetched and no worker runs.
    expect(page.network.list({ urlIncludes: '/sw.js' })).toEqual([]);
    // Only the page's worker matters: full Chrome builds also run built-in extension workers (chrome-extension://).
    expect(ctx.serviceWorkers().filter((w) => w.url.includes('/sw.js'))).toEqual([]);
    await ctx.close();
    await browser.close();
  });
});

describe('session expiration', () => {
  it('expires sessions after their TTL and refuses further use', async () => {
    const sessions = env.bw.local.sessions;
    const s = await sessions.create({ name: 'short-lived', ttl: 50 });
    expect(s.info(false).expiresAt).not.toBeNull();
    await new Promise((r) => setTimeout(r, 80));
    const expired = await sessions.cleanup();
    expect(expired).toContain(s.id);
    expect(s.status).toBe('expired');
    expect(() => sessions.get(s.id)).toThrow(SessionError);
  });
});
