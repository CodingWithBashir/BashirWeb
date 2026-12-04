import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AmbiguousElementError, BashirWeb, ValidationError, by, startServer, type BashirWebServer } from 'bashirweb';

import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';

const TOKEN_A = 'test-token-aaaaaaaaaaaaaaaa';
// The server reads BASHIRWEB_BROWSER like any runtime (CI runs this suite per engine).
const engine = process.env['BASHIRWEB_BROWSER'] ?? 'chromium';
const TOKEN_B = 'test-token-bbbbbbbbbbbbbbbb';
let fx: FixtureServer;
let server: BashirWebServer;
let url: string;
let dataDir: string;

beforeAll(async () => {
  fx = await startFixtureServer();
  dataDir = mkdtempSync(join(tmpdir(), 'bw-server-'));
  const started = await startServer({
    configFile: false,
    config: {
      runtime: { dataDir },
      logging: { level: 'silent' },
      crawler: { perDomainDelay: 0 },
      // The fixture site runs on 127.0.0.1; hosted mode blocks private networks unless explicitly allowed.
      server: {
        host: '127.0.0.1',
        port: 0,
        tokens: [TOKEN_A, TOKEN_B],
        allowPrivateNetwork: true,
        rateLimit: { windowMs: 60_000, max: 500 },
        maxSessionsPerToken: 3,
      },
    },
  });
  server = started.server;
  url = started.url;
});

afterAll(async () => {
  await server?.close();
  await fx?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const client = (token = TOKEN_A) => new BashirWeb({ runtime: 'remote', endpoint: url, token, configFile: false, env: false });

describe('hosted server', () => {
  it('serves health without auth and rejects missing/invalid tokens', async () => {
    const health = await (await fetch(`${url}/health`)).json();
    expect(health.version).toBe('0.1.0');
    expect(health.status).toBe('ok');
    // No internals (paths, engines) for unauthenticated callers.
    expect(health.checks).toBeUndefined();
    const detailed = await (await fetch(`${url}/health`, { headers: { authorization: `Bearer ${TOKEN_A}` } })).json();
    expect(detailed.checks).toBeDefined();
    expect((await fetch(`${url}/v1/info`)).status).toBe(401);
    expect((await fetch(`${url}/v1/info`, { headers: { authorization: 'Bearer wrong-token-xxxxxxxxxx' } })).status).toBe(401);
    expect((await fetch(`${url}/v1/info`, { headers: { authorization: `Bearer ${TOKEN_A}` } })).status).toBe(200);
  });

  it('drives a remote page through the unified SDK', async () => {
    const bw = await client().initialize();
    expect(bw.runtime).toBe('remote');
    const page = await bw.open(`${fx.url}/forms.html`);
    expect(await page.title()).toBe('Forms fixture');
    expect((await page.smart.fill('Email address', 'remote@example.com')).success).toBe(true);
    expect((await page.smart.select('Country', 'Kenya')).success).toBe(true);
    expect((await page.click('#counter')).success).toBe(true);
    await expect(page.smart.find('Delete')).rejects.toBeInstanceOf(AmbiguousElementError);
    const shot = await page.screenshot();
    expect(shot.buffer.subarray(1, 4).toString()).toBe('PNG');
    const md = await page.extract({ format: 'markdown' });
    expect(md).toContain('Account forms');
    expect(await page.url()).toBe(`${fx.url}/forms.html`);
    await page.close();
    await bw.shutdown();
  });

  it('exposes element state, accessibility snapshots, emulation and PDF remotely', async () => {
    const bw = await client().initialize();
    const page = await bw.open(`${fx.url}/features.html`);
    expect(await page.count('.item')).toBe(3);
    expect(await page.isVisible('#hidden-note')).toBe(false);
    expect(await page.isDisabled('#locked')).toBe(true);
    expect(await page.inputValue(by.label('Name'))).toBe('Ada');
    expect(await page.innerText('.item', { index: 2 })).toBe('Gamma');
    expect(await page.getAttribute('#locked', 'value')).toBe('fixed');
    expect(await page.allTextContents('.item')).toEqual(['Alpha', 'Beta', 'Gamma']);
    await expect(page.innerText('.item')).rejects.toBeInstanceOf(AmbiguousElementError);
    expect((await page.setChecked('#compact', true)).success).toBe(true);
    expect(await page.isChecked('#compact')).toBe(true);
    // Ticking "I agree" is consequential; remote clients cannot do it without approval.
    await expect(page.setChecked('#agree', true)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    expect((await page.clear('#name')).success).toBe(true);
    expect(await page.inputValue('#name')).toBe('');
    const snap = await page.ariaSnapshot({ mode: 'ai' });
    const ref = /button "Count 0" \[ref=((?:f\d+)?e\d+)\]/.exec(snap)?.[1];
    expect(ref).toBeTruthy();
    await page.click(by.ref(ref!));
    expect(await page.innerText('#counter')).toBe('Count 1');
    await page.emulateMedia({ media: 'print' });
    expect(await page.isVisible('#screen-only')).toBe(false);
    await page.setViewport({ width: 600, height: 500 });
    if (engine === 'chromium') {
      const pdf = await page.pdf({ format: 'A5' });
      expect(pdf.buffer.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.bytes).toBe(pdf.buffer.length);
    } else await expect(page.pdf()).rejects.toBeInstanceOf(ValidationError);
    await page.close();
    await bw.shutdown();
  });

  it('never lets remote selector actions skip the approval gate (regression)', async () => {
    const bw = await client().initialize();
    const page = await bw.open(`${fx.url}/guard.html`);
    await expect(page.click('#wipe')).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    await expect(page.check('#agree')).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    await expect(page.press('Enter', { selector: '#amount' })).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    expect((await page.click('#amount')).success).toBe(true);
    await expect(page.press('Enter')).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    expect((await page.click('#ok')).success).toBe(true);
    // A client cannot switch the guard off through options.
    const { sessionId } = page as unknown as { sessionId: string };
    const res = await fetch(`${url}/v1/sessions/${sessionId}/pages/${page.id}/actions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN_A}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'click', args: { selector: '#wipe', options: { guardConsequential: false } } }),
    });
    expect(res.status).toBe(403);
    expect(await page.innerText('#log')).toBe('details');
    await page.close();
    await bw.shutdown();
  });

  it('isolates sessions between tokens and enforces quotas', async () => {
    const a = await client(TOKEN_A).initialize();
    const b = await client(TOKEN_B).initialize();
    const s = await a.sessions.create({ name: 'mine' });
    expect((await b.sessions.list()).length).toBe(0);
    await expect(b.sessions.destroy(s.id)).rejects.toThrow();
    const extra = [await a.sessions.create(), await a.sessions.create()];
    await expect(a.sessions.create()).rejects.toThrow(/quota/i);
    for (const x of [s, ...extra]) await a.sessions.destroy(x.id);
    await a.shutdown();
    await b.shutdown();
  });

  it('runs crawl and workflow jobs and remote search', async () => {
    const bw = await client().initialize();
    const report = await bw.crawl({ seeds: [`${fx.url}/`], maxPages: 20 });
    expect(report.status).toBe('completed');
    expect(report.fetched).toBeGreaterThan(3);
    const r = await bw.search('hydroelectric', { mode: 'local' });
    expect(r.results[0]?.title).toBe('Hydroelectric Dams Explained');
    const run = await bw.workflows.run({
      name: 'remote wf',
      steps: [
        { type: 'navigate', url: `${fx.url}/forms.html` },
        { type: 'extract', selector: 'h1', format: 'text', saveAs: 'h' },
      ],
    });
    expect(run.status).toBe('completed');
    expect(String(run.vars['h']).trim()).toBe('Account forms');
    const tool = await bw.agent.call('web_search', { query: 'turbine', mode: 'local' });
    expect(tool.ok).toBe(true);
    await bw.shutdown();
  });

  it('reports index statistics for the dashboard (auth required)', async () => {
    expect((await fetch(`${url}/v1/index/stats`)).status).toBe(401);
    const res = await fetch(`${url}/v1/index/stats`, { headers: { authorization: `Bearer ${TOKEN_B}` } });
    expect(res.status).toBe(200);
    const stats = await res.json();
    // The crawl in the previous test filled the shared server index.
    expect(stats).toMatchObject({ backend: 'sqlite-fts5', domains: 1 });
    expect(stats.documents).toBeGreaterThan(3);
    expect(stats.topDomains[0]).toMatchObject({ domain: '127.0.0.1' });
  });

  it('extracts remotely with robots.txt enforced', async () => {
    const bw = await client().initialize();
    const doc = await bw.extract(`${fx.url}/table.html`);
    expect(doc.tables.length).toBeGreaterThan(0);
    expect(doc.url).toContain('/table.html');
    expect(doc).not.toHaveProperty('fetch');
    // /private/ is disallowed by the fixture robots.txt.
    await expect(bw.extract(`${fx.url}/private/secret.html`)).rejects.toMatchObject({ code: 'SEARCH', message: expect.stringMatching(/robots/i) });
    await bw.shutdown();
  });

  it('answers /health as degraded when the search index cannot be opened', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw-broken-'));
    // A directory where the SQLite file should be makes opening the index fail.
    mkdirSync(join(dir, 'search', 'index.db'), { recursive: true });
    const broken = await startServer({
      configFile: false,
      config: { runtime: { dataDir: dir }, logging: { level: 'silent' }, server: { host: '127.0.0.1', port: 0, tokens: [TOKEN_A] } },
    });
    try {
      const res = await fetch(`${broken.url}/health`, { headers: { authorization: `Bearer ${TOKEN_A}` } });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe('degraded');
      expect(body.checks.index.error).toEqual(expect.any(String));
    } finally {
      await broken.server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to start on a public interface without tokens', async () => {
    await expect(
      startServer({
        configFile: false,
        env: false,
        config: { runtime: { dataDir }, logging: { level: 'silent' }, server: { host: '0.0.0.0', port: 0, tokens: [] } },
      }),
    ).rejects.toThrow(/without authentication/);
  });
});
