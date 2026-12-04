# Search

BashirWeb ships its own search pipeline: **crawl → parse → normalize → dedupe → SQLite FTS5 index → rank**. It needs no API keys. External sources are optional and keyless, and results always say where they came from.

Crawling and content extraction each have dedicated guides:

- [Crawling](crawling.md) — robots/sitemaps, pause/resume, incremental crawl and change detection.
- [Content extraction](extraction.md) — text, markdown and structured extraction.

This page focuses on the index, the query API, search modes, sources and result labelling.

## Crawling

Crawling populates the index. The full crawl API (options, robots/sitemap handling, pause/resume,
incremental crawl and change detection, the crawl report) is documented in [Crawling](crawling.md).
A quick example:

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();
const report = await bw.crawl({
  seeds: ['https://docs.example.com/'],
  maxDepth: 2,
  maxPages: 200,
  include: ['/guides/'],
  exclude: [/\/changelog\//],
});
console.log(report.status, report.fetched, report.skipped, report.blocked, report.failed);
await bw.shutdown();
```

What the crawler does:

- **robots.txt** (RFC 9309): user-agent group matching, longest-match `Allow`/`Disallow`, `*` and `$` wildcards and `Crawl-delay`. An unreachable robots.txt (5xx or network error) means "disallow all" for that origin; a 4xx means "allow all", as the RFC says.
- **Sitemaps**: robots.txt `Sitemap:` lines and `/sitemap.xml`, including sitemap indexes and plain-text sitemaps.
- **Politeness**: `perDomainDelay` per host (a larger `Crawl-delay` wins), global `concurrency`, and retries with backoff for 429/5xx/network errors only.
- **Scope**: `sameSite` (seed hosts and subdomains), `include`/`exclude` patterns, `maxDepth` and `maxPages`. The `crawler.maxBytes` config caps the size of each response. Non-HTML assets are skipped and `rel="nofollow"` is respected unless `followNofollow`.
- **Respect for pages**: `<meta name="robots" content="noindex">` and `X-Robots-Tag: noindex` pages are fetched for links but not indexed. `nofollow` stops link extraction.
- **Security**: every request goes through the network policy, checked at connection time. Blocked URLs are recorded with outcome `blocked`.
- **Control**: `bw.local.search.crawl(options)` returns a `CrawlJob` with `cancel()`, `progress()`, `report` and `done`. Pass `signal` to cancel through an `AbortSignal`. `crawler:progress` events are emitted. History is kept (`bw.index.crawlHistory()`).
- **Rendering**: `render: true` loads pages in the shared browser instead of plain HTTP, for client-rendered sites.

## The local index

Pages are stored in SQLite (`dataDir/search/index.db`) with an FTS5 table and weighted BM25 ranking, with the title weighted highest. Matches in the title get a small extra boost.

- **Dedupe**: URLs are normalized (scheme and host case, default ports, `utm_*` and other tracking parameters, sorted query, trailing slashes, fragments). Normalized content gets a 64-bit FNV-1a hash for exact duplicates and a SimHash for near duplicates. Duplicates are recorded but not returned twice.
- **Query syntax**: `solar "pumped storage" -nuclear site:example.com`. User input is never passed to FTS5 as raw syntax.
- **Results** have a snippet (a text window around the first match), a score in [0, 1] derived from BM25 plus the title boost (`bm25` keeps the raw value), and `publishedAt` only when the page states a date.

```ts fragment
await bw.index.addUrl('https://example.com/article'); // fetch + extract + index one URL (robots respected)
await bw.index.addHtml(html, 'https://example.com/x'); // index HTML you already have
const hits = await bw.index.query('pumped storage', { limit: 5 });
console.log(await bw.index.stats()); // documents, duplicates, domains, topDomains, lastIndexedAt
await bw.index.remove('https://example.com/x');
```

### PostgreSQL backend

For a shared or larger index, store it in PostgreSQL 12 or newer (no extensions needed). Install the driver next to BashirWeb (`npm install pg`) and configure:

```ts nocheck
export default defineConfig({
  search: { indexBackend: 'postgres', postgresUrl: process.env.DATABASE_URL },
});
```

Or set `BASHIRWEB_INDEX_BACKEND=postgres` and `BASHIRWEB_POSTGRES_URL=postgres://user:pass@host:5432/db`. The table (`bashirweb_documents`), a GIN index on a weighted, stemmed `tsvector` column and helper indexes are created on first use.

It behaves like the SQLite index: the same query syntax (phrases, `-term`, `site:`, prefix match on the last term), exact and near-duplicate detection, filters, pagination, title boost and snippets. Field weights are title > description > URL words > body, and `bm25` on each hit holds the raw `ts_rank` value. Queries made only of stop words (`the and of`) match nothing, because PostgreSQL's English configuration drops them. Crawl history and the response cache stay in the local `meta.db`.

You can also pass your own client, for example a pool you already have, or PGlite:

```ts nocheck
import pg from 'pg';
import { PostgresSearchIndex, SearchService } from 'bashirweb';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const index = new PostgresSearchIndex({ client: pool, closeClient: () => pool.end(), table: 'bashirweb_documents' });
const search = new SearchService({ config, policy, events, index });
```

To use another store entirely, implement the `SearchIndexBackend` interface and pass it as `index` to `SearchService`.

## Searching

```ts fragment
const res = await bw.search('pumped storage hydro', { mode: 'hybrid', limit: 10, page: 1 });
for (const r of res.results) {
  console.log(r.rank, `[${r.source}]`, r.title, r.url, r.score, r.publishedAt);
}
console.log(res.providers); // per-provider status, counts and timing
console.log(res.warnings); // e.g. a source that failed
```

### Modes

| Mode               | Behaviour                                                                                                                                                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local`            | Local index only. Works offline.                                                                                                                                                                                                         |
| `sources`          | Configured external sources only. Throws `SearchError` if none are configured.                                                                                                                                                           |
| `hybrid` (default) | Local index plus sources, merged with weighted reciprocal-rank fusion (k = 60, `weight` per source). If a source fails, results degrade gracefully and the failure appears in `warnings`.                                                |
| `live`             | Hybrid, then fetches the top N result pages (`liveFetch`, default 3, max 10) to verify them and refresh snippets and dates from the actual page. robots.txt and the network policy apply. `indexLive: true` also adds them to the index. |

### Result labels

`result.source` is one of:

- `index`: from your local index
- `source`: from an external source such as SearXNG (see `providers` and `engines`)
- `live`: fetched and verified during this request
- `cache`: served from the result cache (`origin` keeps the original label, and `generatedAt` says when it was produced)

`score` is `null` unless a provider reported one, and scores from different providers are not comparable. `publishedAt` is `null` unless the page or source states a date. BashirWeb never fabricates either.

Other options: `domains`, `excludeDomains`, `language`, `timeRange`, `sources` (restrict to named sources), `cache: false`, `perDomainLimit` and `signal`.

### Highlights

Each result carries an optional `highlights` field with `<mark>…</mark>`-wrapped copies of the title and snippet, matching the query terms case-insensitively on word boundaries. The raw `title` and `snippet` fields are never modified — `highlights` is a display-ready copy. HTML in the source text is escaped first, so the output is safe to render.

### Suggestions and history

Every search is recorded in a bounded history (1000 entries, most recent first). Two helpers read it:

```ts fragment
const suggestions = await bw.suggest('pumped'); // queries starting with "pumped", most recent first
const recent = await bw.searchHistory(20); // Array<{ query, mode, resultCount, createdAt }>
```

`suggest(prefix)` filters history by prefix (case-insensitive) and de-duplicates; `searchHistory(limit)` returns the recent searches in reverse chronological order. Both are served over HTTP at `GET /v1/search/suggest` and `GET /v1/search/history` (see [server](server.md)).

## SearXNG (optional, keyless)

[SearXNG](https://docs.searxng.org/) is a self-hostable metasearch engine. BashirWeb uses its JSON API.

Run your own instance, for example with Docker. The settings file in `docker/searxng/` already enables the JSON format:

```bash
docker run -d --name searxng -p 127.0.0.1:8080:8080 -v "$PWD/docker/searxng:/etc/searxng" searxng/searxng
export BASHIRWEB_SEARXNG_URL=http://127.0.0.1:8080
```

or configure it in code:

```ts fragment
search: {
  sources: [{ type: 'searxng', name: 'searxng', url: 'http://127.0.0.1:8080', minInterval: 1000, weight: 1 }];
}
```

With the bundled Compose file, `--profile searxng` starts SearXNG next to the server (see [server.md](server.md#docker)). A hosted server blocks private addresses, so the SearXNG host must be listed in `network.allowedHosts` (`BASHIRWEB_ALLOWED_HOSTS=searxng`).

The JSON format must be enabled in SearXNG's `settings.yml` (`search.formats: [html, json]`). `bashirweb doctor` checks every source. Use your own instance; public instances often block automated JSON access, and you should respect their terms.

### Custom sources

```ts fragment
import type { SearchSourceAdapter } from 'bashirweb';

const mySource: SearchSourceAdapter = {
  name: 'intranet',
  type: 'custom',
  async search({ query, page, limit, signal }) {
    const res = await fetch(`https://search.intranet/api?q=${encodeURIComponent(query)}&p=${page}&n=${limit}`, { signal });
    const json = (await res.json()) as { items: Array<{ title: string; link: string; summary: string }> };
    return {
      total: null,
      results: json.items.map((i) => ({ title: i.title, url: i.link, snippet: i.summary, score: null, publishedAt: null, engines: [] })),
    };
  },
};
bw.local.search.registerSource(mySource);
```

## Content extraction

Extraction is documented in full in [Content extraction](extraction.md). The essentials:

Extraction works on any HTML: rendered pages, fetched pages or strings.

```ts fragment
import { extractDocument, htmlToMarkdown } from 'bashirweb';

const doc = await bw.extract('https://example.com/a'); // plain HTTP, robots.txt + network policy enforced (local or remote)
const rendered = await bw.extract(url, { render: true }); // load in the browser first (client-rendered pages)
const fromPage = await page.extract({ format: 'json' }); // from a page you are already driving
const offline = extractDocument(html, { url: 'https://example.com/a' });
const md = htmlToMarkdown(html, { url: 'https://example.com/a' });
```

`ExtractedDocument` contains:

- `title`, `text`, `markdown`, `html` (sanitized: no scripts or event handlers)
- `headings`, `lists`, `tables` (headers plus rows), `links` (absolute, with `rel` and internal/external flag), `images`
- `metadata`: description, keywords, canonical URL, language, author, `publishedAt`/`modifiedAt` (only when stated), OpenGraph, Twitter cards
- `structuredData` (JSON-LD), `wordCount` and `contentStrategy`

Main content is found through `<article>`, `<main>`, `[role=main]` or a text-density score, in that order. Navigation, footers, ads and cookie banners are removed. Pass `mainContent: false` for the whole page, or `selector` for one region.

Extracted content is **untrusted**. `detectPromptInjection()` and `wrapUntrusted()` help agents treat it as data rather than instructions.
