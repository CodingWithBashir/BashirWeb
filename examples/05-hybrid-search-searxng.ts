/**
 * Hybrid search: merge your local index with an external, keyless metasearch source (SearXNG).
 *
 * Run your own SearXNG (see docs/search.md) and set BASHIRWEB_SEARXNG_URL, e.g.
 *   BASHIRWEB_SEARXNG_URL=http://localhost:8888 npx tsx --tsconfig tsconfig.tests.json examples/05-hybrid-search-searxng.ts
 * Without it, this example uses the demo site's SearXNG-compatible test endpoint.
 */
import { BashirWeb } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const searxng = process.env.BASHIRWEB_SEARXNG_URL ?? `${site.url}/searxng`;
const bw = await new BashirWeb({
  configFile: false,
  config: {
    runtime: { dataDir: tempDataDir() },
    crawler: { perDomainDelay: 0 },
    search: { sources: [{ type: 'searxng', name: 'searxng', url: searxng, enabled: true }] },
  },
}).initialize();

try {
  await bw.crawl({ seeds: [`${site.url}/`], maxDepth: 2, maxPages: 20 });
  section('Source health');
  console.log(await bw.local.search.sourceHealth());

  section('Hybrid results (reciprocal-rank fusion, labeled by origin)');
  const res = await bw.search('solar energy', { mode: 'hybrid', limit: 8 });
  for (const r of res.results) console.log(`  [${r.source}${r.engines.length ? `:${r.engines.join('+')}` : ''}] ${r.title} — ${r.url}`);
  console.log('warnings:', res.warnings);
} finally {
  await bw.shutdown();
  await site.close();
}
