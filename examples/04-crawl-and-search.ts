/** Crawl a site (robots.txt + sitemap aware) into the local SQLite FTS5 index, then search it. */
import { BashirWeb } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: tempDataDir() }, crawler: { perDomainDelay: 100 } } }).initialize();

try {
  section('Crawl');
  const report = await bw.crawl({ seeds: [`${site.url}/`], maxDepth: 2, maxPages: 30 });
  console.log(`status=${report.status} fetched=${report.fetched} skipped=${report.skipped} blocked=${report.blocked} failed=${report.failed}`);
  for (const p of report.pages) console.log(`  ${p.outcome.padEnd(10)} ${p.url}${p.reason ? `  (${p.reason})` : ''}`);

  section('Search the local index');
  const res = await bw.search('wind turbines', { mode: 'local', limit: 5 });
  for (const r of res.results) console.log(`  [${r.source}] ${r.title} — ${r.url}\n      ${r.snippet}`);

  section('Query syntax: phrases, exclusions, site filters');
  const q = await bw.search('"solar panels" -wind', { mode: 'local' });
  console.log(q.results.map((r) => r.url));

  section('Cached repeat');
  const again = await bw.search('wind turbines', { mode: 'local', limit: 5 });
  console.log('cached:', again.cached, 'labels:', [...new Set(again.results.map((r) => r.source))]);
  console.log('index stats:', bw.index.stats());
} finally {
  await bw.shutdown();
  await site.close();
}
