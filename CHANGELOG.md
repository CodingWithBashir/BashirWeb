# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [0.10.0] - Unreleased

Audit-era releases. These ship on top of the 0.1.0 baseline.

### Added

- **Credential-based login (v0.10).** `bw.login()` / `loginTo()` fill a login form with credentials
  the caller authorises, submit it, and wait for the logged-in state. A CAPTCHA detected during the
  login is handed to the authorised user via `onCaptcha` to solve in the browser (human-in-the-loop);
  BashirWeb never solves CAPTCHAs automatically. The password is held in memory only and never
  recorded in traces. Evidence: `tests/integration/login.test.ts`.
- **Crawl pause/resume (v0.9).** `startCrawl()` returns a `CrawlJob` with `pause()`, `resume()`,
  `isPaused`, `cancel()` and `done`. The run loop suspends at page boundaries while paused. Evidence:
  `tests/integration/crawl-pause.test.ts`.
- **Incremental crawling and change detection (v0.9).** `crawl({ incremental: true })` skips pages
  whose content hash matches the stored `crawl_fingerprints` row, reporting an `unchanged` outcome and
  a `report.unchanged` counter. Evidence: `tests/integration/crawl-pause.test.ts`.
- **Expanded documentation (v0.6, v0.10).** All READMEs expanded well past their original length; new
  guides added: `docs/installation.md`, `docs/crawling.md`, `docs/extraction.md`, `docs/mcp.md`,
  `docs/troubleshooting.md`, `docs/api-reference.md`, and `CONTRIBUTING.md`. Existing guides
  (architecture, getting-started, security, testing, workflows, agents, search) expanded. The
  "What BashirWeb will not do" safety stance is stated in all READMEs.

### Changed

- **Security: agent tools mark page content untrusted (v0.7).** `web_extract`, `browser_extract`,
  `browser_snapshot`, `web_search` and `crawl` now attach an `untrusted` marker and `injectionWarnings`
  (from `detectPromptInjection`) to their results, so the agent engine and any model it drives treat
  retrieved content as data, never as instructions. Evidence: `tests/integration/agent-untrusted.test.ts`.
- **Docs synchronized (v0.8).** `AUDIT_REPORT.md`, `DEVELOPMENT_STATUS.md` and `README.md` updated to
  reflect the actual source (Trace Viewer, agent untrusted marking, Phase 5–10 rows).
- **Formatting (v0.9).** Applied Prettier across the repo so `pnpm format:check` passes (CI runs it).

### Fixed

- **CI readiness (v0.9).** `pnpm format:check` failed on 33 pre-existing files; now passes.
- **Crawl pump loop (v0.9).** Refactored the pause/resume pump to avoid an async Promise executor
  (`no-async-promise-executor` lint error) while preserving pause-at-page-boundary behaviour.

## [0.1.0] - Unreleased

First pre-release of the library. It has not been published to npm.

### Added

- **Phase 2: advanced browser.**
  - Artifact manager `bw.artifacts` (`list`, `get`, `stats`, `prune`, `delete`), retention and quotas (`artifacts.maxAgeHours`, `artifacts.maxTotalBytes`, `artifacts.maxFiles`), `artifact:created`/`artifact:deleted` events and the `bashirweb artifacts` CLI command.
  - `security.outputs.allowedDirs`: screenshot, PDF, video, screencast, trace, HAR, storage-state, coverage, performance-trace and download output paths are confined (symlink-aware); the data directory is always allowed and the hosted runtime is always confined to it.
  - `security.codeExecution` (default `true`): `false` makes `evaluate`, `addInitScript`, `addScriptTag`, `exposeFunction`, `waitForFunction`, `locator.evaluate(All)` and `frame.evaluate` throw `SecurityError`. The hosted runtime refuses them regardless.
  - `page.localStorage` / `page.sessionStorage`, `storageState({ indexedDB })` / `saveStorageState(path, { indexedDB })`, WebAuthn `context.credentials`, `context.serviceWorkers()` and the `serviceworker` context event.

- **Phase 1: core browser parity.**
  - `BashirLocator`: `page.locator()` and the new `page.getByRole/Text/Label/Placeholder/AltText/Title/TestId()` return strict, auto-waiting locators with `filter({ hasText, hasNotText, has, hasNot, visible })`, `and`, `or`, `first`, `last`, `nth`, `all`, `frameLocator` and `contentFrame`. Actions raise BashirWeb errors and support the approval guard (`{ guardConsequential: true }` or the new `security.approval.guardSelectors`). `page.locator()` stays backward compatible with the old `LocatorAdapter` methods.
  - `BashirFrameLocator`, `page.frameLocator()`, `page.mainFrame()`, `frame.parentFrame()`, `childFrames()`, `waitForLoadState()`, `getBy*` and Playwright's `frame.<action>(selector)` shorthands.
  - Typed events: `page.on/once/off/waitForEvent` (request, response, requestfailed, requestfinished, console, pageerror, dialog, download, popup, framenavigated, frameattached, framedetached, load, domcontentloaded, close, crash, websocket, worker), `context.on('page' | 'close')`, `context.waitForEvent`, `browser.on('context' | 'disconnected')`. Dialog listeners accept or dismiss; unhandled dialogs fall back to the safe default.
  - `context.request()` / `page.request()`: the policy-checked API client sharing the context's cookie jar (Set-Cookie lines a browser would reject are dropped). `context.clearCookies(filter)`, `context.setHTTPCredentials()`, and `cookies/addCookies/clearCookies` on standalone API clients.
  - Context-wide mocks (`context.mock/unmock/clearMocks`), `request.fetch()` inside mock handlers (Playwright's `route.fetch`) with `fulfill: { response }`, and `page.unmock(match, handler?)`.
  - `page.downloads.saveAs(id, path)` / `delete(id)`, `page.waitForLoadState()`, `setTestIdAttribute()` and `browser.testIdAttribute`.
  - `docs/migrating-from-playwright.md`.

- `AUDIT_REPORT.md` (Phase 0 audit) and `playwright-compat/`: a machine-checked map of all 647 public Playwright 1.65.2 members and events. `pnpm run compat` (in CI) fails on unclassified or unknown members, verified rows without test evidence, a Playwright version change or a stale matrix.

- **Browser automation** over Playwright adapters: launch and CDP connect, contexts, pages, tabs, popups, frames and shadow DOM, navigation manager (redirects, SPA detection, HTTP-error policy, retries), network monitoring with redaction and resource blocking, downloads and uploads with path safety, dialogs, console capture.
- **Smart interaction**: deterministic element targeting by role, name, label and text with explainable ranking, ambiguity errors, `near` and `within`, self-healing locators with confidence thresholds, form inspection and label-based form filling with dry run.
- **Visual inspection**: screenshots, visible-element maps with coordinates, layout inspection, annotation, pixel comparison, and an optional vision-adapter hook.
- **Content extraction**: main content, metadata, OpenGraph, JSON-LD, tables, links, images; text, Markdown, sanitized HTML and JSON output.
- **Search**: crawler (robots.txt, sitemaps, limits, politeness, retries, cancellation, history), SQLite FTS5 index with dedupe, local, sources, hybrid and live modes, source-labeled results, cache, SearXNG adapter, custom sources.
- **Workflows**: JSON workflows with validation, variables, control flow, retries, timeouts, cancellation, checkpoints and resume, history, versions, import and export, permissions, and approval gates.
- **Sessions**: isolated sessions, storage-state persistence, TTL and idle expiry.
- **Security**: SSRF network policy with connection-time checks (egress proxy), metadata-endpoint blocking, consequential-action approval, redaction, safe file handling.
- **Agents**: tool registry with structured results, 16 tools, MCP stdio server, optional local-model client (disabled by default).
- **Hosted mode**: HTTP API with token auth, isolation, rate limits, quotas and a job queue; unified remote SDK; Dockerfile and Compose file.
- **CLI** `bashirweb`, and configuration via files, environment and code with validation.
- `bw.extract(url, { render })`, which works in both local and remote runtimes.
- 12 offline examples; unit and integration test suites against local fixture sites.
- Documentation in `docs/`, checked by `pnpm run docs`, which verifies coverage of config keys, env vars, CLI, tools, routes and step types, resolves links and typechecks every snippet.
- `pnpm bench` local micro-benchmarks.
- Connected browsers (`bw.connect`) check HTTP(S) requests and WebSockets against the network policy **after DNS resolution**, so hostnames that resolve to private or metadata addresses are blocked (a rebinding race remains; launched browsers pin the checked IP). Blocked requests emit `network:blocked`.
- Packaged-install tests (`tests/e2e`, `pnpm test:package`) that use the production bundle from a clean consumer project.
- **PostgreSQL index backend** (`search.indexBackend: "postgres"`, `search.postgresUrl`, `BASHIRWEB_INDEX_BACKEND`, `BASHIRWEB_POSTGRES_URL`): weighted full-text search with a GIN index, the same query syntax and dedupe as SQLite, and the optional peer dependency `pg`.
- **Dashboard** (`apps/dashboard`, Vue 3 + Vite + Tailwind), built into the `bashirweb` package and served by `bashirweb server start` at `/` with a strict Content-Security-Policy. It shows live data only: health, index stats, search, jobs, extraction, sessions and tools.
- `GET /v1/index/stats` server route.
- Docker Compose `postgres` profile; the image bundles `pg` and the dashboard.
- **Playwright feature coverage** (docs/browser.md#playwright-feature-coverage):
  - the `by.*` selector builder (`role`, `text`, `label`, `placeholder`, `altText`, `title`, `testId`, `ref`, `within`, `filter`, `or`, `and`, `nth`, `first`, `last`; strings or RegExps), producing Playwright's exact selector strings;
  - `page.ariaSnapshot()` (YAML; `mode: 'ai'` adds refs that `by.ref()` targets) and the `browser_snapshot` agent tool, with `ref` inputs on `browser_click`, `browser_fill` and `browser_select`;
  - element state reads (`count`, `isVisible`, `isHidden`, `isEnabled`, `isDisabled`, `isEditable`, `isChecked`, `inputValue`, `innerText`, `innerHTML`, `getAttribute`, `allTextContents`, `allInnerTexts`) and actions (`clear`, `setChecked`, `selectText`, `blur`, `dispatchEvent`, `highlight`, `chooseFiles`, `dropFiles`);
  - request mocking (`page.mock` / `network.mock`: fulfill, abort, continue with header/method/body overrides, `times`), `mockWebSocket`, WebSocket monitoring, `waitForRequest` and `waitForResponse` (with body access);
  - `addLocatorHandler` for blocking overlays, `waitForFunction`, `addInitScript`, `exposeFunction`, `addScriptTag`, `addStyleTag`, the fake `clock`, `emulateMedia`, `setViewport`, `setExtraHTTPHeaders`, `workers`, `requestGC` and `pause` (headed);
  - output: `pdf()` (Chromium), screenshot `mask`/`maskColor`/`caret`/`scale`/`style`/`omitBackground`/`animations`, video recording (`recordVideo`, `page.video()`), screencasts, JS/CSS coverage and Chromium performance traces;
  - contexts: `grantPermissions`/`clearPermissions`, `setGeolocation`, `setOffline`, `setExtraHTTPHeaders`, `setStorageState`, `addInitScript`, `exposeFunction`, `routeFromHAR`, `tracing` (start/stop/chunks/groups) and `har` recording; new context options (`device`, `geolocation`, `offline`, `httpCredentials`, `recordVideo`, `reducedMotion`, `forcedColors`, `contrast`, `screen`, `serviceWorkers`, `bypassCSP`);
  - `bw.browser.launchPersistent`, `devices()` / `device(name)` and `newApiRequest()`, an HTTP client that checks every request and redirect hop against the network policy and drops credentials on cross-origin redirects;
  - remote parity for the data-only additions (state reads, `clear`, `setChecked`, `ariaSnapshot`, `pdf`, `emulateMedia`, `setViewport`, `network.webSockets`). Code execution and server-side file paths stay local-only.
- `guardConsequential` interaction option. Agent tools use it so that selector- and ref-based clicks get the same approval check as smart actions.
- `pattern` keyword in agent tool schemas; `bashirweb browser install ffmpeg` (needed for video).
- CI jobs for Firefox and WebKit (integration suites), a real PostgreSQL service, and a Docker build with an end-to-end smoke test (`scripts/docker-smoke.mjs`).

### Changed

- **Security:** contexts on `bw.connect()`ed browsers always block service workers (`serviceWorkers: 'allow'` throws), since requests a worker answers skip the interception-based policy.
- `page.visual.screenshot({ path })` and untyped `path` options on locator screenshots are now confined like every other output; the engine never writes caller paths directly.
- The undocumented `BashirLocator.raw` getter was removed (it exposed the unguarded engine locator).
- Health reports `degraded` when the **configured** browser engine is not installed (previously any installed engine counted), and includes `checks.engine`.
- `getConfig()` and `bashirweb config` redact credentials in URLs (for example `search.postgresUrl`).

### Fixed

- A mock or route handler that threw left the request hanging and raised an unhandled rejection; such requests are now aborted (fail closed).
- Promise-returning browser methods (page navigation, frame shorthands, context cookie/mock methods, locator actions) no longer throw synchronously; they reject (audit risk R5).
- **Security:** hosted-API page actions, workflow selector steps and selector-less key presses (Enter/Space) skipped the approval gate. Remote clients could click a consequential control by CSS selector, even with `guardConsequential: false`. They are now always classified; Enter also checks the submit controls of the surrounding form. Regression tests are in `server.test.ts`, `workflow.test.ts` and `mcp.test.ts`.

- **Node.js requirement.** `engines` said `>=22.13.0`, but `node:sqlite` only bundles FTS5 from 22.16.0 (and 24.0.0; no 23.x release has it). On 22.13 to 22.15 the index failed to open. The range is now `>=22.16.0 <23 || >=24`, and `doctor` and the index error message name it. The Docker image no longer pins 22.13.1. A CI job runs on exactly 22.16.0.
- `/health` returned HTTP 500 when the search index could not be opened; it now reports `degraded` with the error in `checks.index`.
- WebKit downloads started by `<a download>` never left the browser, because WebKit ignores proxy authentication for them. WebKit now gets an unauthenticated egress proxy (still policy-enforcing).

- A URL blocked by the network policy (for example `http://169.254.169.254/`) was reported as a robots.txt error (`SEARCH`, HTTP 502) when robots.txt was respected, because the robots.txt request was blocked first. It is now a `SecurityError` (HTTP 403), and crawls record the page as `blocked`.

- Markdown output for forms: one label per line, button text kept, no stray whitespace; `<br>` hard breaks and code-block indentation preserved.
- Public type declarations no longer reference `pngjs` (`decodePng` returns a `DecodedImage`), so TypeScript consumers don't need `@types/pngjs`.
- `ensureDataDir` returned a `bashirweb.db` path that nothing used; it now returns the real `search` directory (`DataDirLayout`).

[0.1.0]: https://github.com/CodingWithBashir/BashirWeb/releases/tag/v0.1.0
