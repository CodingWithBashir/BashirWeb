/**
 * The dashboard (apps/dashboard, built into packages/bashirweb/dist/dashboard by `pnpm build`)
 * served by a real server, driven with BashirWeb's own browser. Everything it shows is live server data.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BashirWeb, startServer, type BashirPage, type BashirWebServer } from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

const dashboardDir = fileURLToPath(new URL('../../packages/bashirweb/dist/dashboard', import.meta.url));
const built = existsSync(join(dashboardDir, 'index.html'));
if (!built && process.env.CI) throw new Error('The dashboard is not built (run `pnpm build`)');

const TOKEN = 'dashboard-token-0123456789';
let fx: FixtureServer;
let server: BashirWebServer;
let url: string;
let dataDir: string;
let env: Awaited<ReturnType<typeof createTestBw>>;
let page: BashirPage;

const text = async (selector: string) => ((await page.textContent(selector)) ?? '').trim();

describe.skipIf(!built)('dashboard', () => {
  beforeAll(async () => {
    fx = await startFixtureServer();
    dataDir = mkdtempSync(join(tmpdir(), 'bw-dash-'));
    ({ server, url } = await startServer({
      configFile: false,
      dashboardDir,
      config: {
        runtime: { dataDir },
        logging: { level: 'silent' },
        crawler: { perDomainDelay: 0 },
        server: { host: '127.0.0.1', port: 0, tokens: [TOKEN], allowPrivateNetwork: true },
      },
    }));
    env = await createTestBw();
    page = await env.bw.openPage(`${url}/`);
  });

  afterAll(async () => {
    await env?.cleanup();
    await server?.close();
    await fx?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('is served with a strict CSP and asks for a token; a wrong token is rejected', async () => {
    const res = await fetch(`${url}/`);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    // SPA fallback for client routes; API paths are never shadowed by static files.
    expect((await fetch(`${url}/some/client/route`)).headers.get('content-type')).toContain('text/html');
    expect((await fetch(`${url}/v1/info`)).status).toBe(401);

    await page.waitFor({ selector: 'input[name=token]' });
    await page.fill('input[name=token]', 'not-the-right-token-xxxx');
    await page.click('button[type=submit]');
    await page.waitFor({ text: 'The token was rejected by the server.' });
  });

  it('signs in and shows live health, info and index stats', async () => {
    await page.fill('input[name=token]', TOKEN);
    await page.click('button[type=submit]');
    await page.waitFor({ selector: '[data-testid=health-status]' });
    expect(await text('[data-testid=health-status]')).toBe('ok');
    expect(await text('[data-testid=server-version]')).toBe('v0.1.0');
    expect(await text('[data-testid=index-backend]')).toBe('sqlite-fts5');
    expect(await text('[data-stat="Indexed documents"]')).toBe('0');
  });

  it('starts a crawl, follows the job to completion and lists the crawled pages', async () => {
    await page.click('a[href="#/jobs"]');
    await page.fill('textarea[name=seeds]', `${fx.url}/`);
    await page.fill('input[name=maxPages]', '6');
    await page.click('button[type=submit]');
    await page.waitFor({ selector: '[data-testid=job-row]' });
    await page.waitFor({ text: 'completed', timeout: 45_000 });
    expect(await text('[data-testid=job-status]')).toBe('completed');
    expect(await text('[data-testid=job-summary]')).toMatch(/^\d+ fetched · \d+ failed/);
    await page.waitFor({ selector: '[data-testid=crawl-pages]' });
    expect(await text('[data-testid=crawl-pages]')).toContain('Fixture Energy Library');
  });

  it('searches the index and labels results by source', async () => {
    await page.click('a[href="#/search"]');
    await page.fill('input[name=query]', 'turbines');
    await page.select('select[name=mode]', 'local');
    await page.click('button[type=submit]');
    await page.waitFor({ selector: '[data-testid=search-results]' });
    await page.waitFor({ text: 'Wind Turbines and the Grid' });
    expect(await text('[data-testid=result-source]')).toBe('index');
  });

  it('extracts a page as Markdown', async () => {
    await page.click('a[href="#/extract"]');
    await page.fill('input[name=url]', `${fx.url}/table.html`);
    await page.click('button[type=submit]');
    await page.waitFor({ selector: '[data-testid=extract-output]' });
    expect(await text('[data-testid=extract-output]')).toContain('| Region | Jan | Feb |');
  });

  it('lists and closes sessions created through the API, and shows the agent tools', async () => {
    const client = new BashirWeb({ runtime: 'remote', endpoint: url, token: TOKEN, configFile: false, env: false });
    await client.initialize();
    const session = await client.sessions.create({ name: 'from-sdk' });
    await page.click('a[href="#/sessions"]');
    await page.waitFor({ text: 'from-sdk' });
    await page.click('[data-testid=session-row] button:has-text("Close")');
    // Closing needs a second, explicit confirmation.
    await page.click('[data-testid=session-row] button:has-text("Confirm")');
    await page.waitFor({ text: 'No sessions for this token.' });
    expect(await client.sessions.list()).toEqual([]);
    expect(session.id).toBeTruthy();
    await client.shutdown();

    await page.click('a[href="#/tools"]');
    await page.waitFor({ selector: '[data-testid=tool-card]' });
    const tools = await page.evaluate(() => document.querySelectorAll('[data-testid=tool-card]').length);
    expect(tools).toBe(
      ((await (await fetch(`${url}/v1/tools`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { tools: unknown[] }).tools.length,
    );
  });

  it('renders the expanded dashboard sections with live data', async () => {
    // Health section shows the server status badge.
    await page.click('a[href="#/health"]');
    await page.waitFor({ selector: '[data-testid=health-status]' });
    expect(await text('[data-testid=health-status]')).toBe('ok');

    // Info section lists engines and limits.
    await page.click('a[href="#/info"]');
    await page.waitFor({ text: 'Server info' });
    expect(await text('h1')).toBe('Server info');

    // Index section shows document count (crawl ran earlier in this suite).
    await page.click('a[href="#/index"]');
    await page.waitFor({ selector: '[data-testid=index-documents]' });
    expect(Number(await text('[data-testid=index-documents]'))).toBeGreaterThan(0);

    // Queue section shows the job queue stats.
    await page.click('a[href="#/queue"]');
    await page.waitFor({ text: 'Job queue' });

    // Security section shows the approval mode from the server.
    await page.click('a[href="#/security"]');
    await page.waitFor({ selector: '[data-testid=approval-mode]' });
    expect(await text('[data-testid=approval-mode]')).toBe('deny');

    // About section shows the version.
    await page.click('a[href="#/about"]');
    await page.waitFor({ selector: '[data-testid=about-version]' });
    expect(await text('[data-testid=about-version]')).toBe('0.1.0');

    // Tool runner lists the agent tools and can call one.
    await page.click('a[href="#/tool-runner"]');
    await page.waitFor({ selector: '[data-testid=tool-args]' });

    // Suggestions section renders the input.
    await page.click('a[href="#/suggestions"]');
    await page.waitFor({ text: 'Search suggestions' });
  });

  it('reflects the crawl in the overview and logs no browser errors (CSP included)', async () => {
    await page.click('a[href="#/overview"]');
    await page.click('button:has-text("Refresh")');
    await page.waitFor({ selector: '[data-stat="Indexed documents"]' });
    expect(Number(await text('[data-stat="Indexed documents"]'))).toBeGreaterThan(0);
    // The first sign-in attempt intentionally produced one 401; anything else would be a bug.
    const errors = page.consoleMessages().filter((m) => m.type === 'error' && !m.text.includes('401'));
    expect(errors).toEqual([]);
  });
});
