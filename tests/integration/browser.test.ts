import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AmbiguousElementError, ApprovalRequiredError, ElementNotFoundError, SecurityError, compareScreenshots, type BashirPage } from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;

beforeAll(async () => {
  fx = await startFixtureServer();
  env = await createTestBw({ security: { uploads: { allowedDirs: [] } } });
});

afterAll(async () => {
  await env?.cleanup();
  await fx?.close();
});

async function open(path: string): Promise<BashirPage> {
  return env.bw.openPage(`${fx.url}${path}`);
}

describe('browser basics', () => {
  it('reports the configured engine in health, degraded when it is not installed', async () => {
    const health = await env.bw.health();
    const engine = env.bw.getConfig().browser.engine;
    expect(health.checks['engine']).toBe(engine);
    const installed = (health.checks['engines'] as Array<{ engine: string; source: string }>).find((e) => e.engine === engine)!.source !== 'missing';
    expect(installed).toBe(true); // this suite launches that engine below
    expect(health.status).toBe('ok');
    const missing = (health.checks['engines'] as Array<{ engine: string; source: string }>).find((e) => e.source === 'missing');
    if (missing) {
      const other = await createTestBw({ browser: { engine: missing.engine as 'firefox' } });
      try {
        expect((await other.bw.health()).status).toBe('degraded');
      } finally {
        await other.cleanup();
      }
    }
  });

  it('launches the configured engine, navigates, reads title and closes cleanly', async () => {
    const page = await open('/');
    expect(await page.title()).toBe('Fixture Energy Library');
    expect(page.url()).toBe(`${fx.url}/`);
    await page.close();
    expect(page.isClosed).toBe(true);
  });

  it('follows redirects and reports them', async () => {
    const page = await open('/redirect?to=/articles/wind.html');
    expect(page.url()).toBe(`${fx.url}/articles/wind.html`);
    const nav = await page.goto(`${fx.url}/redirect?to=/articles/hydro.html`);
    expect(nav.redirects.length).toBeGreaterThan(0);
    expect(nav.status).toBe(200);
    await page.close();
  });

  it('returns HTTP errors without throwing by default', async () => {
    const page = await open('/');
    const nav = await page.goto(`${fx.url}/status/404`);
    expect(nav.ok).toBe(false);
    expect(nav.status).toBe(404);
    await page.close();
  });

  it('clicks, fills, selects and checks with CSS selectors', async () => {
    const page = await open('/forms.html');
    expect((await page.click('#counter')).success).toBe(true);
    expect(await page.textContent('#clicks')).toBe('1');
    await page.fill('#fullname', 'Amina');
    await page.select('#country', 'Kenya');
    await page.check('input[name=newsletter]');
    const values = await page.adapter.evaluate(
      () => ({
        name: (document.querySelector('#fullname') as HTMLInputElement).value,
        country: (document.querySelector('#country') as HTMLSelectElement).value,
        news: (document.querySelector('input[name=newsletter]') as HTMLInputElement).checked,
      }),
      undefined,
    );
    expect(values).toEqual({ name: 'Amina', country: 'ke', news: true });
    await page.close();
  });

  it('handles SPA (history API) navigation', async () => {
    const page = await open('/spa.html');
    await page.smart.click('About');
    await page.waitFor({ url: '/spa/about' });
    expect(page.url()).toBe(`${fx.url}/spa/about`);
    expect(await page.textContent('h1')).toBe('About view');
    await page.close();
  });

  it('waits for dynamically inserted content', async () => {
    const page = await open('/dynamic.html');
    await page.smart.click('Load results');
    await page.waitFor({ selector: '.result' });
    const text = await page.extract({ format: 'text' });
    expect(text).toContain('Result two');
    // Smart actions wait for late elements up to the timeout.
    expect((await page.smart.click('Show more', { timeout: 3000 })).success).toBe(true);
    await page.close();
  });

  it('opens popups and new tabs', async () => {
    const page = await open('/tabs.html');
    const popup = await page.waitForPopup(() => page.smart.click('Open hydro popup'));
    await popup.waitFor({ loadState: 'load' });
    expect(await popup.title()).toBe('Hydroelectric Dams Explained');
    expect(page.context.pages().length).toBeGreaterThanOrEqual(2);
    await popup.close();
    const tab = await page.waitForPopup(() => page.smart.click('Open wind article in new tab'));
    await tab.waitFor({ loadState: 'load' });
    expect(await tab.title()).toBe('Wind Turbines and the Grid');
    expect(page.url()).toContain('/tabs.html');
    await tab.close();
    await page.close();
  });

  it('works inside iframes and open shadow roots', async () => {
    const page = await open('/frames.html');
    const frame = await page.frame('inner');
    await frame.fill('#city', 'Butare');
    expect(await frame.textContent('#echo')).toBe('Butare');
    const r = await page.smart.click('Shadow action');
    expect(r.success).toBe(true);
    const out = await page.adapter.evaluate(() => document.querySelector('shadow-card')!.shadowRoot!.getElementById('shadow-out')!.textContent, undefined);
    expect(out).toBe('done');
    await page.close();
  });
});

describe('smart interaction', () => {
  it('fills fields by label and placeholder and selects by visible text', async () => {
    const page = await open('/forms.html');
    expect((await page.smart.fill('Email address', 'amina@example.com')).success).toBe(true);
    expect((await page.smart.fill('Jane Doe', 'Amina Uwase')).success).toBe(true);
    expect((await page.smart.select('Country', 'Rwanda')).success).toBe(true);
    expect((await page.smart.check('Subscribe to newsletter')).success).toBe(true);
    expect((await page.smart.check('Pro')).success).toBe(true);
    const v = await page.adapter.evaluate(
      () => [
        (document.querySelector('#email') as HTMLInputElement).value,
        (document.querySelector('#fullname') as HTMLInputElement).value,
        (document.querySelector('#country') as HTMLSelectElement).value,
        (document.querySelector('input[value=pro]') as HTMLInputElement).checked,
      ],
      undefined,
    );
    expect(v).toEqual(['amina@example.com', 'Amina Uwase', 'rw', true]);
    await page.close();
  });

  it('refuses to guess between equally good candidates', async () => {
    const page = await open('/forms.html');
    const error = await page.smart.find('Delete').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AmbiguousElementError);
    expect((error as AmbiguousElementError).details['candidates']).toBeDefined();
    // `near` disambiguates by DOM proximity to visible text (same list item wins).
    const b = await page.smart.find({ text: 'Delete', near: 'Report B' });
    expect(b.selector).toContain('li:nth-of-type(2)');
    const a = await page.smart.find({ text: 'Delete', near: 'Report A' });
    expect(a.selector).toContain('li:nth-of-type(1)');
    // An anchor that does not exist does not silently pick one.
    await expect(page.smart.find({ text: 'Delete', near: 'Report Z' })).rejects.toBeInstanceOf(AmbiguousElementError);
    await page.close();
  });

  it('reports missing elements with a typed error', async () => {
    const page = await open('/forms.html');
    await expect(page.smart.click('Launch rocket', { timeout: 500 })).rejects.toBeInstanceOf(ElementNotFoundError);
    await page.close();
  });

  it('requires approval for consequential actions (deny mode)', async () => {
    const page = await open('/forms.html');
    await expect(page.smart.click('Place order')).rejects.toBeInstanceOf(ApprovalRequiredError);
    expect(await page.textContent('#ordered')).toBe('no');
    // Explicitly resolving ambiguity still requires approval for a destructive action.
    await expect(page.smart.click({ text: 'Delete', index: 1 })).rejects.toBeInstanceOf(ApprovalRequiredError);
    expect(await page.textContent('#deleted')).toBe('none');
    // A one-time grant allows exactly one action.
    env.bw.local.approvals.grant('purchase', 1);
    expect((await page.smart.click('Place order')).success).toBe(true);
    expect(await page.textContent('#ordered')).toBe('yes');
    await page.close();
  });

  it('requires approval for an element with an explicit data-bw-consequential hint', async () => {
    const page = await open('/forms.html');
    // "Save draft" is harmless by keyword, but carries the explicit hint.
    await expect(page.click('#hint-action', { guardConsequential: true })).rejects.toBeInstanceOf(ApprovalRequiredError);
    expect(await page.textContent('#hint-clicked')).toBe('no');
    // Granting the destructive category (the hint maps to it) allows the action.
    env.bw.local.approvals.grant('destructive', 1);
    await page.click('#hint-action', { guardConsequential: true });
    expect(await page.textContent('#hint-clicked')).toBe('yes');
    await page.close();
  });

  it('inspects forms and masks password values', async () => {
    const page = await open('/forms.html');
    await page.fill('#password', 'hunter2');
    const form = await page.smart.inspectForm(0);
    const pw = form.fields.find((f) => f.kind === 'password');
    expect(pw).toBeDefined();
    expect(JSON.stringify(form)).not.toContain('hunter2');
    const forms = await page.smart.inspectForms();
    expect(forms.length).toBe(2);
    await page.close();
  });

  it('fills a whole form from label → value data (dry run validates mapping)', async () => {
    const page = await open('/forms.html');
    const dry = await page.smart.fillForm({ 'Full name': 'Grace', Country: 'Uganda', 'Short bio': 'Engineer' }, { form: 1, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.mapping.map((m) => m.key).sort()).toEqual(['Country', 'Full name', 'Short bio']);
    expect(await page.adapter.evaluate(() => (document.querySelector('#fullname') as HTMLInputElement).value, undefined)).toBe('');
    const r = await page.smart.fillForm({ 'Full name': 'Grace', Country: 'Uganda', 'Short bio': 'Engineer', Plan: 'Pro' }, { form: 1 });
    expect(r.filled.length).toBe(4);
    expect(r.submitted).toBe(false);
    expect(await page.adapter.evaluate(() => (document.querySelector('#country') as HTMLSelectElement).value, undefined)).toBe('ug');
    await page.close();
  });

  it('keeps working when ids, classes and structure change but the accessible name stays', async () => {
    const page = await open('/recovery.html');
    expect((await page.smart.click('Apply coupon')).success).toBe(true);
    await page.goto(`${fx.url}/recovery.html?v=2`);
    const r = await page.smart.click('Apply coupon');
    expect(r.success).toBe(true);
    expect(await page.textContent('#out')).toBe('applied');
    await page.close();
  });
});

describe('visual, extraction, files and network', () => {
  it('takes real screenshots and compares them', async () => {
    const page = await open('/forms.html');
    const a = await page.screenshot();
    expect(a.buffer.subarray(1, 4).toString()).toBe('PNG');
    expect(a.width).toBe(1280);
    const b = await page.screenshot();
    expect(compareScreenshots(a.buffer, b.buffer).identical).toBe(true);
    await page.fill('#fullname', 'A visible change in the input');
    const c = await page.screenshot();
    const diff = compareScreenshots(a.buffer, c.buffer);
    expect(diff.identical).toBe(false);
    expect(diff.diffPixels).toBeGreaterThan(0);
    const layout = await page.visual.inspectLayout();
    expect(layout.viewport.width).toBe(1280);
    await page.close();
  });

  it('extracts structured content, tables and metadata', async () => {
    const page = await open('/articles/solar.html');
    const doc = await page.extract();
    expect(doc.title).toBe('How Solar Panels Convert Sunlight');
    expect(doc.metadata.author).toBe('Amina Uwase');
    expect(doc.metadata.publishedAt).toBe('2024-03-15T09:00:00.000Z');
    expect(doc.tables[0]?.headers).toEqual(['Type', 'Typical efficiency']);
    expect(doc.structuredData.length).toBe(1);
    const md = await page.extract({ format: 'markdown' });
    expect(md).toContain('# How Solar Panels Convert Sunlight');
    expect(md).toContain('| Monocrystalline | 20-23% |');
    await page.close();
  });

  it('downloads files into the data directory', async () => {
    const page = await open('/upload.html');
    const rec = await page.waitForDownload(() => page.smart.click('Download report'));
    expect(rec.status).toBe('completed');
    expect(rec.suggestedFilename).toBe('report.csv');
    expect(rec.path?.startsWith(env.dataDir)).toBe(true);
    await page.close();
  });

  it('uploads only from allowed directories', async () => {
    const page = await open('/upload.html');
    const file = join(env.dataDir, 'upload-me.txt');
    writeFileSync(file, 'hello upload');
    await expect(page.smart.uploadFile('Document', file)).rejects.toBeInstanceOf(SecurityError);
    await page.close();

    // A second instance that allows the directory can upload, and the server receives the file.
    const allowed = await createTestBw({ security: { uploads: { allowedDirs: [env.dataDir] } } });
    try {
      const up = await allowed.bw.openPage(`${fx.url}/upload.html`);
      const r = await up.smart.uploadFile('Document', file);
      expect(r.success).toBe(true);
      await up.click('button[type=submit]');
      await up.waitFor({ selector: '#filename' });
      expect(await up.textContent('#filename')).toBe('upload-me.txt');
      await up.close();
    } finally {
      await allowed.cleanup();
    }
  });

  it('records network traffic and blocks metadata endpoints', async () => {
    const page = await open('/articles/solar.html');
    const summary = page.network.summary();
    expect(summary.total).toBeGreaterThan(0);
    await expect(page.goto('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(SecurityError);
    await page.close();
  });
});

describe('sessions', () => {
  it('isolates sessions and persists/restores storage state', async () => {
    const sessions = env.bw.local.sessions;
    const a = await sessions.create({ name: 'a' });
    const b = await sessions.create({ name: 'b' });
    const pa = await a.newPage();
    await pa.goto(`${fx.url}/forms.html`);
    await a.context.addCookies([{ name: 'sid', value: 'abc', url: fx.url }]);
    await pa.adapter.evaluate(() => localStorage.setItem('k', 'v'), undefined);
    const pb = await b.newPage();
    await pb.goto(`${fx.url}/forms.html`);
    expect(await pb.adapter.evaluate(() => localStorage.getItem('k'), undefined)).toBeNull();
    await sessions.save(a.id);
    await sessions.destroy(a.id);
    const restored = await sessions.restore(a.id, { id: 'restored' });
    const pr = await restored.newPage();
    await pr.goto(`${fx.url}/forms.html`);
    expect(await pr.adapter.evaluate(() => localStorage.getItem('k'), undefined)).toBe('v');
    expect((await restored.context.cookies()).some((c) => c.name === 'sid')).toBe(true);
    await sessions.destroy('restored', { deleteSaved: true });
    await sessions.destroy(b.id);
  });
});
