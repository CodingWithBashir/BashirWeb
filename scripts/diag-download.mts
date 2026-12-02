// TEMPORARY CI diagnostic: why does WebKit not report a download in the integration suite?
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFixtureServer } from '../tests/fixtures/server.ts';
import { EgressProxy, NetworkPolicy } from '../packages/security/dist/index.js';
import { BashirWeb } from '../packages/bashirweb/dist/index.js';

const require = createRequire(join(process.cwd(), 'packages/browser/package.json'));
const pw = require('playwright-core');
const engine = process.env.BASHIRWEB_BROWSER ?? 'webkit';
const fx = await startFixtureServer();
const seen = () => fx.requests.filter((r: { url?: string; path?: string }) => String(r.url ?? r.path ?? r).includes('report.csv')).length;

async function raw(label: string, proxyOpts: Record<string, unknown> | undefined, href: string) {
  const before = seen();
  const browser = await pw[engine].launch({
    ...(proxyOpts ? { proxy: proxyOpts } : {}),
    ...(engine === 'chromium' && process.env.BASHIRWEB_CHROMIUM_PATH ? { executablePath: process.env.BASHIRWEB_CHROMIUM_PATH } : {}),
  });
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  let result = 'no download';
  try {
    await page.goto(`${fx.url}/upload.html`);
    if (href !== 'default') await page.evaluate((h: string) => document.querySelector('a')!.outerHTML.length && (document.body.innerHTML += h), href);
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click(href === 'default' ? 'a[download]' : '#diag')]);
    result = `download ok: ${d.suggestedFilename()} failure=${await d.failure()}`;
  } catch (e) {
    result = `ERR ${(e as Error).message.split('\n')[0]}`;
  }
  console.log(`[${engine}] ${label}: ${result}; fixture saw report.csv requests: ${seen() - before}`);
  await browser.close();
}

const policy = new NetworkPolicy({ allowLocalhost: true, allowPrivateNetwork: true });
const authProxy = new EgressProxy({ policy, requireAuth: true });
await authProxy.start();
const openProxy = new EgressProxy({ policy, requireAuth: false });
await openProxy.start();
console.log('fixture requests shape:', JSON.stringify(fx.requests[0] ?? null));

await raw('no proxy, <a download>', undefined, 'default');
await raw('auth proxy, <a download>', authProxy.playwrightProxy, 'default');
await raw('no-auth proxy, <a download>', openProxy.playwrightProxy, 'default');
await raw('auth proxy, plain link (no download attr)', authProxy.playwrightProxy, '<a id="diag" href="/files/report.csv">plain</a>');
await raw('no proxy, plain link', undefined, '<a id="diag" href="/files/report.csv">plain</a>');
console.log('auth proxy blocked:', JSON.stringify(authProxy.blocked));

const bw = new BashirWeb({ configFile: false, config: { runtime: { dataDir: mkdtempSync(join(tmpdir(), 'diag-')) }, logging: { level: 'debug' } } });
await bw.initialize();
try {
  const before = seen();
  const page = await bw.openPage(`${fx.url}/upload.html`);
  const rec = await page.waitForDownload(() => page.smart.click('Download report'), 8000).catch((e: Error) => e.message);
  console.log(`[${engine}] BashirWeb smart.click: ${JSON.stringify(rec)}; fixture saw: ${seen() - before}`);
} finally {
  await bw.shutdown();
}
await authProxy.stop();
await openProxy.stop();
await fx.close();
