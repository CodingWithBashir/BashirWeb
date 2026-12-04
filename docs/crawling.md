# Crawling

BashirWeb's crawler discovers and fetches pages from a set of seed URLs, respecting `robots.txt`,
sitemaps and rate limits by default, and feeds the results into the local search index. This page
covers the crawl API, options, robots/sitemap handling, pause/resume, incremental crawling and change
detection, and the crawl report.

## Overview

The crawler is part of the `@bashirweb/search` package and is exposed through the `BashirWeb`
facade. It fetches HTML over HTTP (or renders it in a browser with `render: true`), extracts the
document and its links, and indexes the content. By default it:

- respects `robots.txt` (including `crawl-delay`),
- discovers and follows sitemaps,
- stays within the seed sites (`sameSite`),
- rate-limits requests per domain.

It does **not** bypass access controls, CAPTCHAs or paywalls, and it does not ship any stealth or
anti-detection features.

## Basic crawl

```ts fragment
const report = await bw.crawl({ seeds: ['https://example.com'], maxDepth: 2, maxPages: 50 });
console.log(report.visited, report.fetched, report.failed);
console.log(report.status); // 'completed'
```

`crawl()` returns a `CrawlReport` once the crawl finishes. For long-running crawls you can cancel
with an `AbortSignal`:

```ts fragment
const controller = new AbortController();
const report = await bw.crawl({ seeds: ['https://example.com'], signal: controller.signal });
// Later: controller.abort(); // the report status becomes 'cancelled'
```

## Crawl options

| Option           | Type                                           | Default | Description                                                                                           |
| ---------------- | ---------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `seeds`          | `string[]`                                     | —       | **Required.** URLs to start crawling from.                                                            |
| `maxDepth`       | `number`                                       | —       | Maximum link depth from the seeds. Unset means unlimited.                                             |
| `maxPages`       | `number`                                       | —       | Maximum number of pages to visit. Unset means unlimited.                                              |
| `concurrency`    | `number`                                       | —       | Number of pages fetched in parallel.                                                                  |
| `perDomainDelay` | `number`                                       | —       | Minimum delay (ms) between requests to the same host. The robots `crawl-delay` is honoured if larger. |
| `respectRobots`  | `boolean`                                      | `true`  | Respect `robots.txt`.                                                                                 |
| `sameSite`       | `boolean`                                      | `true`  | Restrict crawling to the seed sites' origins.                                                         |
| `useSitemaps`    | `boolean`                                      | `true`  | Seed the queue from sitemaps declared in `robots.txt` and `/sitemap.xml`.                             |
| `include`        | `Array<string \| RegExp>`                      | —       | Only crawl URLs matching at least one pattern (substring or `RegExp`).                                |
| `exclude`        | `Array<string \| RegExp>`                      | —       | Skip URLs matching any pattern.                                                                       |
| `followNofollow` | `boolean`                                      | `false` | Follow `rel="nofollow"` links.                                                                        |
| `retries`        | `number`                                       | —       | Retries for failed fetches.                                                                           |
| `timeout`        | `number`                                       | —       | Per-request timeout (ms).                                                                             |
| `render`         | `boolean`                                      | `false` | Render pages in a browser instead of plain HTTP fetching (needed for JS-heavy sites).                 |
| `signal`         | `AbortSignal`                                  | —       | Cancel the crawl.                                                                                     |
| `onPage`         | `(page: CrawledPage) => void \| Promise<void>` | —       | Called for every successfully processed page.                                                         |
| `incremental`    | `boolean`                                      | `false` | Skip pages whose content is unchanged since the last crawl (change detection).                        |

## Robots and sitemaps

The crawler parses `robots.txt` for disallow rules, crawl delays and declared sitemaps. A seed whose
`robots.txt` blocks all crawling is recorded as `blocked` rather than failing the crawl. When
`useSitemaps` is on (the default), the crawler discovers `sitemap.xml` (and sitemap indexes) and
adds their URLs to the queue at depth 1.

You can opt out of either behaviour:

```ts fragment
await bw.crawl({
  seeds: ['https://example.com'],
  respectRobots: false,
  useSitemaps: false,
});
```

## Pause and resume

For long crawls, `startCrawl()` returns a `CrawlJob` you can pause and resume at page boundaries.
In-flight pages finish; no new pages start while paused.

```ts fragment
const job = bw.startCrawl({ seeds: ['https://example.com'], maxDepth: 3, maxPages: 200 });
// ...later, pause at the next page boundary:
await job.pause();
console.log(job.isPaused, job.report.status); // true 'paused'
// ...and resume:
job.resume();
const report = await job.done; // resolves when the crawl completes
```

`CrawlJob` exposes:

- `report` — the live `CrawlReport` (status, counters, pages).
- `done` — a `Promise<CrawlReport>` that resolves when the crawl finishes (completed, cancelled or failed).
- `pause()` — suspend at the next page boundary.
- `resume()` — continue a paused crawl.
- `isPaused` — whether the job is currently paused.
- `cancel()` — cancel the crawl.

Pause/resume is available on the local runtime. The hosted `crawl` endpoint runs jobs on the server
and exposes progress over the job queue (see [Server](server.md)).

## Incremental crawling and change detection

With `incremental: true`, the crawler compares each fetched page's content against a stored
fingerprint (a SHA-256 content hash kept in the `crawl_fingerprints` table). Unchanged pages are
skipped and reported with an `unchanged` outcome and a `report.unchanged` counter, rather than
re-fetched and re-indexed. New or changed pages are fetched and their fingerprint recorded.

```ts fragment
const first = await bw.crawl({ seeds: ['https://example.com'], incremental: false });
// First run: establishes fingerprints.
const second = await bw.crawl({ seeds: ['https://example.com'], incremental: true });
console.log(second.unchanged, second.fetched); // unchanged pages, changed/new pages
```

Use incremental crawling for routine re-indexing of a site you own: it avoids re-downloading and
re-indexing content that has not changed.

## The crawl report

`crawl()` and `job.done` resolve to a `CrawlReport`:

| Field                      | Type                                                              | Description                                                             |
| -------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `id`                       | `string`                                                          | Unique crawl ID.                                                        |
| `seeds`                    | `string[]`                                                        | The seed URLs.                                                          |
| `status`                   | `'running' \| 'paused' \| 'completed' \| 'cancelled' \| 'failed'` | Final status.                                                           |
| `startedAt` / `finishedAt` | `string \| null`                                                  | ISO timestamps.                                                         |
| `durationMs`               | `number`                                                          | Total duration.                                                         |
| `visited`                  | `number`                                                          | Pages visited.                                                          |
| `fetched`                  | `number`                                                          | Pages successfully fetched and indexed.                                 |
| `failed`                   | `number`                                                          | Pages that failed (network/HTTP errors).                                |
| `skipped`                  | `number`                                                          | Pages skipped (non-HTML content type, etc.).                            |
| `blocked`                  | `number`                                                          | Pages blocked by robots.txt.                                            |
| `unchanged`                | `number`                                                          | Pages skipped because their content was unchanged (incremental crawls). |
| `queued`                   | `number`                                                          | Pages still in the queue at the end.                                    |
| `pages`                    | `CrawlPageRecord[]`                                               | Per-page records (url, outcome, status, duration, links).               |
| `robots`                   | `Array<{ origin: string; status: string }>`                       | Robots.txt status per origin.                                           |
| `error`                    | `string \| null`                                                  | Error message if the crawl failed.                                      |

Each page record's `outcome` is one of `'fetched'`, `'skipped'`, `'failed'`, `'blocked'` or
`'unchanged'`.

## Crawling from the CLI

```bash
bashirweb crawl https://example.com --depth 2 --max-pages 100
bashirweb crawl https://example.com --no-sitemaps --render
bashirweb crawl https://example.com --json   # machine-readable report
```

See [CLI](cli.md) for all flags.

## Indexing

Crawl results are written to the local search index (SQLite FTS5 by default, or PostgreSQL). To
manage the index directly:

```bash
bashirweb index add https://example.com    # add a single URL
bashirweb index stats                       # index statistics
```

See [Search](search.md) for the index backends and query API, and [Configuration](configuration.md)
for the crawler and index settings.
