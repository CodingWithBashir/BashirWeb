# Development status

_Last updated: 2026-12-02 · version 0.1.0 (pre-release, not published to npm)_

This file is the honest record of what works. "Tested" means covered by the automated suite (`pnpm test`): Vitest unit tests, integration tests with a real Chromium against the local fixture site, and packaged-install tests. No test touches the public internet.

Current verification: `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test` (all files passing), `pnpm examples` (12/12), `pnpm run docs` (coverage, links and typechecked snippets).

## Implemented and tested

| Area              | What                                                                                                                                                                                                                                                                                                       | Tests                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Browser           | Launch Chromium, contexts, pages, navigate, redirects reported, HTTP errors without throwing, SPA (history API) detection, waits, popups and tabs, iframes and open shadow roots, clean shutdown                                                                                                           | `integration/browser`                                              |
| Browser           | Connect to an existing Chromium over CDP (`bw.connect`); HTTP(S) and WebSocket policy enforcement with DNS-resolved checks                                                                                                                                                                                 | `integration/connect`                                              |
| Interaction       | Click, fill, select, check, press, type, hover, scroll, upload (allowed dirs only), download (data dir, blocked extensions, size limit)                                                                                                                                                                    | `integration/browser`                                              |
| Smart interaction | Targets by role, name, label, placeholder and text; deterministic ranking with reasons; `AmbiguousElementError` (never a random pick); typed not-found errors; `near` and `within`; self-healing after DOM changes with confidence thresholds; form inspection (password masking), `fillForm` with dry run | `integration/browser`, `unit/browser-units`                        |
| Approval          | Consequential-action classification, deny/prompt/allow modes, one-time grants, history; enforced in smart actions, `fillForm({ submit })`, Enter-in-form, workflows and agent tools                                                                                                                        | `unit/security`, `integration/browser`, `integration/workflow`     |
| Visual            | Real screenshots (PNG/JPEG), visible elements with boxes in viewport, page and screenshot coordinates, layout inspection, annotation, pixel diff with changed region                                                                                                                                       | `integration/browser`, `unit/browser-units`                        |
| Extraction        | Title, main content, headings, lists, tables, links, images, meta, OpenGraph, Twitter, JSON-LD, canonical, author, dates only when stated; text, Markdown (forms as one label per line, button text kept), sanitized HTML and JSON output                                                                  | `unit/storage-extraction`, `integration/browser`                   |
| Network           | Request/response monitoring with redaction, resource blocking, summary, metadata endpoints blocked                                                                                                                                                                                                         | `integration/browser`                                              |
| Crawler           | robots.txt (RFC 9309), sitemaps (index and text), depth and page limits, per-host delay and Crawl-delay, retries for transient errors only, cancellation, progress events, history, noindex and nofollow                                                                                                   | `integration/search`, `unit/search`                                |
| Index             | SQLite FTS5 with BM25 and title boost, URL normalization, exact and near-duplicate dedupe, safe query parsing (phrases, `-term`, `site:`), pagination                                                                                                                                                      | `unit/search`, `integration/search`                                |
| Search            | Modes local, sources, hybrid (RRF) and live; source labels (`index`, `source`, `live`, `cache`); response cache; SearXNG adapter; no invented scores or dates                                                                                                                                              | `integration/search`, `unit/search`                                |
| Workflows         | Validation with paths, inputs, variables, all step types, if/repeat/retry, loop bounds, `maxSteps`, timeouts, cancellation, checkpoints and resume, history, versions, export and import, permissions, sensitive-value redaction, no retry of consequential steps                                          | `unit/workflow`, `integration/workflow`                            |
| Sessions          | Isolation, storage state save/restore (0600), TTL and idle expiry, `sessions.persist` switch                                                                                                                                                                                                               | `integration/browser`, `integration/connect`, `integration/search` |
| Security          | SSRF policy with connection-time DNS checks (egress proxy for launched browsers, validating lookup for the fetcher), obfuscated IPs, redirect re-validation, path safety, redaction                                                                                                                        | `unit/security`, `integration/search`, `integration/browser`       |
| Agent             | Tool registry with JSON Schema validation and structured results; 15 tools; MCP over stdio (2025-06-18, 2025-03-26, 2024-11-05)                                                                                                                                                                            | `unit/agent-server`, `integration/mcp`                             |
| Hosted server     | HTTP API, bearer tokens (constant-time), per-token isolation, rate limits, session and job quotas, job queue with long-poll and cancellation, public `/health`, refuses public bind without tokens                                                                                                         | `unit/agent-server`, `integration/server`                          |
| Remote SDK        | `new BashirWeb({ runtime: 'remote' })` for search, crawl, extract, pages (smart and visual), sessions, workflow runs and agent tools; typed errors rebuilt client-side; tokens never sent over plain HTTP to non-local hosts                                                                               | `integration/server`, `unit/agent-server`                          |
| CLI               | init, version, config, doctor, status, search, crawl, index, extract, browser list/launch/install, workflow validate/run/list/history, server start/stop, mcp                                                                                                                                              | `integration/cli` (subset), manual                                 |
| Config            | TS/JS/JSON files, `BASHIRWEB_*` env, programmatic; schema validation with paths; documented defaults                                                                                                                                                                                                       | `unit/core`                                                        |
| Packaging         | Production bundle (`pnpm deploy --prod`, as used by Docker) installed into a clean consumer project: ESM entry, `.d.ts` typecheck from a strict TS consumer, CLI, index + search, browser fill and screenshot; no dev or AI packages shipped                                                               | `e2e/package`                                                      |
| Optional local AI | Ollama and OpenAI-compatible client (disabled by default), summarize, vision adapter; no AI SDKs in any package (ESLint-enforced)                                                                                                                                                                          | `unit/local-model`                                                 |

## Implemented, not covered by automated tests

- **CLI commands** `browser launch`, `browser install` (verified manually, including a dry run), `server start/stop` (verified manually), `status`, `doctor` (manual), `workflow list/history`.
- **Benchmarks** (`pnpm bench`): index, extraction, policy checks and browser interaction timings. Informational only.
- **Docker image** (`docker/Dockerfile`, `docker-compose.yml`). The sandbox has no Docker, so **the image has never been built here**. The production install path it uses was verified directly and is now covered by `tests/e2e/package.test.ts`: `pnpm --filter bashirweb deploy --prod`, then the deployed package is used from a clean project.

- **CI** (`.github/workflows/ci.yml`): build, lint, format check, typecheck, docs check, the full test suite with Playwright-managed Chromium, and the examples. It has not run yet, because it only runs on GitHub.

## Partially implemented and known limitations

- **Firefox and WebKit.** The adapter is engine-agnostic and `browser.engine` accepts them, but only Chromium is tested. Expect gaps (for example, CDP connect is Chromium-only).
- **Connected browsers** (`bw.connect`) are protected by intercepting HTTP(S) requests and WebSockets, with static checks plus checks on the resolved addresses (cached 10 s per host). A **DNS-rebinding race remains**: the browser re-resolves the name itself, and only launched browsers (egress proxy) pin the checked IP.
- **Agent tools don't mark page content as untrusted automatically.** `wrapUntrusted` and `detectPromptInjection` are available, but callers must apply them to tool output before handing it to a model.
- **Closed shadow roots** are not reachable, which is a platform restriction. Open shadow roots and iframes are scanned.
- **Index backends.** Only SQLite FTS5. The `SearchIndexBackend` interface exists for other stores.

## Planned

- **PostgreSQL index backend.** `search.indexBackend: "postgres"` is rejected at startup with a clear error until it exists. OpenSearch is not planned yet.
- **Dashboard** (`apps/dashboard`, Vue 3 + Vite + Tailwind), the final and lowest-priority phase. **Not started.** `server.dashboard` and `startServer({ dashboardDir })` can already serve a built static app.
- Firefox and WebKit integration test runs in CI.

## Blocked

- Nothing is blocked by missing access. The Docker build only needs an environment with Docker.

## Deliberately out of scope

CAPTCHA solving, paywall, login or access-control bypass, stealth and anti-detection, and mandatory cloud or AI services. See [docs/security.md](docs/security.md#out-of-scope-by-design).
