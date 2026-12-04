/**
 * Start the hosted HTTP API in-process and drive it with the same SDK in remote mode.
 * In production run `bashirweb server start` or the Docker image instead (see docs/server.md).
 */
import { randomBytes } from 'node:crypto';
import { BashirWeb, startServer } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const token = randomBytes(24).toString('hex');
const { server, url } = await startServer({
  configFile: false,
  config: {
    runtime: { dataDir: tempDataDir() },
    crawler: { perDomainDelay: 0 },
    // The demo site is on 127.0.0.1, which hosted mode blocks unless explicitly allowed.
    server: { host: '127.0.0.1', port: 0, tokens: [token], allowPrivateNetwork: true },
  },
});

const remote = await new BashirWeb({ runtime: 'remote', endpoint: url, token, configFile: false, env: false }).initialize();
try {
  section('Health');
  console.log(await remote.health());

  section('Remote page, same API as local');
  const page = await remote.open(`${site.url}/forms.html`);
  console.log(await page.title());
  await page.smart.fill('Email address', 'remote@example.com');
  console.log((await page.smart.inspectForm('login')).fields.map((f) => `${f.label}=${f.value ?? ''}`));
  await page.close();

  section('Server-side crawl + search jobs');
  const report = await remote.crawl({ seeds: [`${site.url}/`], maxDepth: 1, maxPages: 10 });
  console.log('crawl fetched', report.fetched);
  console.log((await remote.search('wind', { mode: 'local' })).results.map((r) => r.title));
} finally {
  await remote.shutdown();
  await server.close();
  await site.close();
}
