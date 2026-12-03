# BashirWeb

**Local-first browser automation, web search, crawling and content extraction for TypeScript, with a deterministic "smart" interaction layer and an optional hosted server.**

BashirWeb wraps Playwright with a safer, higher-level API. It has its own crawler and SQLite full-text search index, a workflow engine, agent and MCP tools, and an HTTP server with a remote SDK that mirrors the local API. Every core feature works **without AI models, API keys, paid search APIs or cloud accounts**.

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();
const page = await bw.openPage('https://example.com/login');

await page.smart.fill('Email address', 'amina@example.com');
await page.smart.fill('Password', process.env.PASSWORD!, { sensitive: true });
await page.smart.click('Sign in button'); // ranked by role, accessible name and label; never a random pick

console.log(await page.extract({ format: 'markdown' }));
await bw.shutdown();
```

> **Status: 0.1.0, pre-release.** The library, CLI, hosted server and remote SDK are implemented and tested against local fixture sites. The optional dashboard and the PostgreSQL index backend are **not** implemented yet. See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md) for exactly what is implemented, tested, partial or planned.

## Features

| Area                    | What you get                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Browser automation**  | Chromium, Firefox and WebKit, each tested in CI (CDP connect is Chromium-only). Navigation with redirect tracking and SPA settling, tabs and popups, iframes and shadow DOM, downloads, guarded uploads, dialogs, network monitoring with header/URL redaction.                                                                                                                                                                                                                                   |
| **Playwright features** | The `by.*` locator builder (role, label, text, test id, filters; identical to Playwright's selectors), accessibility snapshots with `[ref=…]` targets, element state reads, request and WebSocket mocking, HAR record/replay, traces, video, screencasts, PDF, coverage, fake clock, media/device/geolocation/offline emulation, init scripts, locator handlers for overlays, persistent profiles and a policy-checked API client. See [browser.md](docs/browser.md#playwright-feature-coverage). |
| **Smart interaction**   | `page.smart.click / fill / select / check / find / inspectForm / fillForm`. Deterministic ranking over roles, accessible names, labels, placeholders and nearby text. Ambiguity raises `AmbiguousElementError` with diagnostics. Self-healing locators with confidence thresholds, stricter for consequential actions.                                                                                                                                                                            |
| **Visual inspection**   | Real screenshots, visible-element maps with bounding boxes, layout regions, annotation and pixel diffs. No computer-vision model required.                                                                                                                                                                                                                                                                                                                                                        |
| **Search**              | Built-in crawler: robots.txt (RFC 9309), sitemaps, depth and page limits, per-host rate limits, retries, cancellation, history. Pages flow into a SQLite FTS5 index with BM25 ranking, near-duplicate detection, phrase/exclusion/`site:` syntax, pagination and caching. Optional keyless SearXNG source, hybrid fusion and live verification. Every result is labeled with its origin; scores and dates are never invented.                                                                     |
| **Extraction**          | Title, main content, headings, lists, tables, links, images, meta, OpenGraph, JSON-LD, canonical URL, author and dates, as text, Markdown, sanitized HTML or JSON.                                                                                                                                                                                                                                                                                                                                |
| **Workflows**           | JSON workflows: navigate/click/fill/select/scroll/wait/extract/screenshot/download/upload/tabs, plus `if`, `repeat`, `retry`, `checkpoint` and `verify`. Validation, timeouts, cancellation, resume from checkpoints, versioning, import/export, history, loop caps and secret redaction.                                                                                                                                                                                                         |
| **Agents**              | Tools with JSON-schema validation and structured results (`web_search`, `web_extract`, `crawl`, `browser_*`, including accessibility snapshots with ref-based actions), plus an MCP server over stdio.                                                                                                                                                                                                                                                                                            |
| **Hosted mode**         | HTTP API with bearer tokens, per-token isolation, rate limits, quotas, a job queue and `/health`. Docker image. The unified SDK switches with `runtime: 'remote'`.                                                                                                                                                                                                                                                                                                                                |
| **Security**            | SSRF protection at connection time through a policy-enforcing egress proxy (private networks, metadata endpoints, DNS rebinding, unsafe redirects; DNS-resolved checks for connected browsers). Download/upload path safety, redaction everywhere, and human approval for consequential actions (deny by default).                                                                                                                                                                                |
| **Optional local AI**   | `bw.ai` talks to a model **you** run (Ollama or an OpenAI-compatible server) over plain HTTP. It is off by default, no vendor SDK is involved, and nothing else depends on it.                                                                                                                                                                                                                                                                                                                    |

## Install

Requirements: **Node.js 22.16+ (22.x) or 24+**. The index uses the built-in `node:sqlite` with FTS5, which Node first bundles in 22.16.0 and 24.0.0 (no 23.x release has it).

```bash
npm install bashirweb          # or: pnpm add bashirweb
npx bashirweb browser install  # downloads Chromium for the bundled Playwright version (add --with-deps on Linux)
npx bashirweb doctor           # checks Node, SQLite FTS5, browsers, data dir and search sources
```

Already have Chromium? Set `BASHIRWEB_CHROMIUM_PATH=/path/to/chrome` instead of downloading.

## Quick tour

```ts
import { BashirWeb, AmbiguousElementError } from 'bashirweb';

const bw = await new BashirWeb({ config: { crawler: { maxPages: 50 } } }).initialize();

// Crawl a site into the local index (robots.txt and sitemaps respected), then search it.
await bw.crawl({ seeds: ['https://docs.example.com/'], maxDepth: 2 });
const { results } = await bw.search('rate limits', { mode: 'local' });
for (const r of results) console.log(`[${r.source}] ${r.title} ${r.url}`);

// Deterministic interaction with explicit disambiguation.
const page = await bw.openPage('https://example.com/items');
try {
  await page.smart.find('Delete');
} catch (e) {
  if (e instanceof AmbiguousElementError) console.log(e.details['candidates']); // never guesses
}
const target = await page.smart.find({ text: 'Delete', near: 'Report B' });

// Workflows
const run = await bw.workflows.run({
  name: 'Search docs',
  steps: [
    { type: 'navigate', url: 'https://docs.example.com' },
    { type: 'fill', target: 'Search', value: 'webhooks' },
    { type: 'press', key: 'Enter' },
    { type: 'extract', format: 'markdown', saveAs: 'results' },
  ],
});
console.log(run.status, run.vars.results);

await bw.shutdown();
```

The same code runs against a hosted server:

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb({ runtime: 'remote', endpoint: 'https://bashirweb.internal:7070', token: process.env.BASHIRWEB_TOKEN }).initialize();
```

## CLI

```bash
bashirweb init                                # create bashirweb.config.json
bashirweb crawl https://docs.example.com --depth 2
bashirweb search "webhooks retry" --mode local
bashirweb extract https://example.com/article --format markdown
bashirweb workflow run ./workflow.json --input name=Amina
bashirweb server start                        # hosted HTTP API
bashirweb mcp                                 # MCP server over stdio for agent clients
```

See [docs/cli.md](docs/cli.md) for every command.

## Documentation

- [Getting started](docs/getting-started.md)
- [Configuration reference](docs/configuration.md)
- [Browser automation, smart interaction and visual inspection](docs/browser.md)
- [Migrating from Playwright](docs/migrating-from-playwright.md)
- [Testing framework](docs/testing.md)
- [Search, crawling and extraction](docs/search.md)
- [Workflows](docs/workflows.md)
- [Agent tools, MCP and optional local AI](docs/agents.md)
- [Hosted server, HTTP API, remote SDK and Docker](docs/server.md)
- [Security model](docs/security.md)
- [CLI](docs/cli.md)
- [Architecture](docs/architecture.md)
- [Examples](examples/README.md): 12 runnable scripts that work offline against a bundled demo site
- [Changelog](CHANGELOG.md) · [Development status](DEVELOPMENT_STATUS.md)

## What BashirWeb will not do

BashirWeb does not bypass CAPTCHAs, paywalls, logins or other access controls, and it ships no stealth or anti-detection features. Crawling respects robots.txt and rate limits by default. Consequential actions (purchases, deletions, payments, publishing, sending messages, account changes) are denied unless you configure an approval mechanism, and they are never retried automatically.

## Development

```bash
pnpm install
pnpm build            # tsc project references → packages/*/dist (ESM + .d.ts)
pnpm typecheck
pnpm test             # unit + integration + packaged install (local fixture sites only, no internet; run pnpm build first)
pnpm test:unit        # unit tests only (no browser needed)
pnpm test:integration # browser integration tests only
pnpm test:package     # packaged install: production bundle used from a clean consumer project (needs pnpm build)
pnpm test:e2e         # integration + packaged install
pnpm lint
pnpm run docs         # docs cover every config key, env var, CLI command, tool and route; links resolve; snippets typecheck
pnpm examples         # runs all examples against the offline demo site
pnpm bench            # local performance measurements
```

Use `pnpm run docs` (or `pnpm docs:check`). Plain `pnpm docs` is a built-in pnpm command that only prints the package's npm URL.

No system Chromium in your dev environment? `pnpm setup:chromium-fallback` extracts a portable build into `.cache/chromium/`, and the tests pick it up automatically.

## License

[MIT](LICENSE)
