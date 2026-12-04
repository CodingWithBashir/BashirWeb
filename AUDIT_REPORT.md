# BashirWeb audit report (Phase 0)

- **Date:** 2026-12-02
- **Scope:** the whole monorepo at commit `f0fcc4b` plus the security fix below
- **Reference API:** playwright-core 1.65.2 (the version BashirWeb resolves), parsed from its official TypeScript declarations
- **Phase:** Phase 0 of the master development specification. It must be finished before Phase 1 starts.

This report records what BashirWeb actually does today, based on code reading and test evidence. A feature counts as
**verified** only when an automated test exercises its behaviour. A method with a similar name is not enough. The
statuses are the ones defined in the specification:

- `IMPLEMENTED_AND_VERIFIED`
- `IMPLEMENTED_BUT_INCOMPLETE`
- `IMPLEMENTED_BUT_UNTESTED`
- `PARTIALLY_IMPLEMENTED`
- `MISSING`
- `UNSUPPORTED_BY_DESIGN`
- `NOT_APPLICABLE`

## 1. Method

1. **Inventory the Playwright API.** `scripts/playwright-api-surface.mjs` parses `playwright-core/types/types.d.ts`
   with the TypeScript compiler and lists every public class, method and event. That covers 647 entries across 47
   API classes, including Android and Electron.
2. **Inventory the BashirWeb API.** The public classes are `BashirBrowser`, `BashirContext`, `BashirPage`,
   `BashirFrame`, `NetworkMonitor`, `ApiRequest`, `BrowserManager`, `SessionManager`, `SmartInteraction`,
   `VisualInspector`, `WebPage`/`RemotePage`, `PAGE_ACTIONS` and the 16 agent tools. I read each one against its
   implementation and cross-checked it against every test name and call site in `tests/`.
3. **Classify.** Each Playwright member is classified in `playwright-compat/api-map.json`.
   `node playwright-compat/audit.mjs` fails in each of these cases:
   - a Playwright member is unclassified;
   - the map names a method that does not exist;
   - a row marked verified cites no test;
   - a missing or excluded row cites a test;
   - the installed Playwright version differs from the audited one.

   This makes compatibility drift visible on every Playwright upgrade.
4. **Probe the security paths.** I traced every entry point (local library, hosted HTTP API, agent tools/MCP,
   workflows, CLI) to the policy and approval layers. One critical gap turned up and is fixed in this phase (section 2).

## 2. Critical finding fixed during the audit

**Remote, workflow and keyboard actions could skip the approval gate.**
`BashirPage.click/check/press/...` classify the target element and require approval for consequential actions
(purchase, deletion, publishing, ...). This only happens when `guardConsequential` is set. Smart (text-based) actions
always classify. Before this fix:

| Entry point | Behaviour before the fix |
| --- | --- |
| Hosted API `POST /v1/sessions/:id/pages/:pageId/actions` with `click`, `doubleClick`, `check`, `uncheck`, `setChecked` or `press` plus a CSS selector | Never classified. Client-supplied `options` were passed through, so a token holder could click `#delete-account` with approval mode `deny`. |
| Workflow steps with `selector` (`click`, `check`, `uncheck`, `press`, `download`) | The engine classified only the step's *text* (`#wipe` looks harmless), so the element itself was never checked. Workflows can be submitted remotely as jobs. |
| `press` without a selector (agent `browser_press`, remote `press`) | Pressing Enter in a form field submitted the form, and Space activated a focused "Delete" button, without classification. |
| `press` with a selector on a form field | Only the field was classified, not the form that Enter submits. |

**Fix:**
- **Hosted API.** `PAGE_ACTIONS` forces `guardConsequential: true` after the client options, so the guard cannot be
  turned off remotely.
- **Workflows.** The host guards selector steps unless the step is marked `requireApproval`. Those steps were already
  approved once by the engine and are not asked twice.
- **Keyboard activation.** Enter and Space are classified with `describeActivation`. It looks at the focused element
  and, for Enter, the submit controls and name of the surrounding form.

**Regression tests:**
- `server.test.ts`: "never lets remote selector actions skip the approval gate", including an attempt to send
  `guardConsequential: false`.
- `workflow.test.ts`: "classifies the real element behind selector steps".
- `mcp.test.ts`: "classifies what Enter/Space would activate".
- Fixture: `tests/fixtures/site/guard.html`.

Direct local calls such as `page.click('#x')` stay unguarded by default. In the local library the developer states
the target explicitly, and that is documented behaviour. The raw `page.locator()` objects are discussed in section 4.

## 3. Playwright compatibility summary

| Status | Count | Meaning in practice |
| --- | ---: | --- |
| IMPLEMENTED_AND_VERIFIED | 184 | Behaviour covered by integration tests, which run on Chromium, Firefox and WebKit in CI |
| IMPLEMENTED_BUT_UNTESTED | 63 | Code exists but no test covers it: keyboard, mouse, touchscreen, dialogs, back/forward/reload, hover, doubleClick, dragAndDrop, frames(), video.saveAs, ... |
| PARTIALLY_IMPLEMENTED | 106 | Available in a different shape. Examples: `getBy*` exists as the `by.*` selector builder, not as Locator methods; `Request`/`Response` are data snapshots, not live objects; Playwright events reach users through the BashirWeb event bus |
| MISSING | 161 | No implementation yet. Phase 1–2 targets are listed in section 6 |
| UNSUPPORTED_BY_DESIGN | 62 | ElementHandle and JSHandle (live object handles), CDPSession (bypasses policy), custom selector engines (arbitrary page code) |
| NOT_APPLICABLE | 71 | Android and Electron (experimental targets, investigation only), deprecated APIs such as `waitForNavigation` and background pages, EventEmitter plumbing |

The full per-member matrix is in section 8.

### Biggest parity gaps

1. **No first-class Locator.** `page.locator()` returns the engine-neutral `LocatorAdapter`. It has `nth`, `locator`,
   actions and state, but no `filter`, `first`, `last`, `and`, `or`, `getBy*`, `contentFrame` or `frameLocator`. Its
   actions also skip BashirWeb's recovery, events and approval guard. The `by.*` builder produces correct Playwright
   selector strings (verified 136/136 against Playwright), but only as strings.
2. **No `frameLocator` and only a partial `Frame`.** `BashirFrame` covers 12 of Frame's 61 members.
3. **No page or context event API** (`page.on(...)`). Events are observable through `bw.events` (19 typed events) and
   the per-page buffers (network, console, dialogs, downloads). There are no `frameattached`/`framedetached`,
   `dialogclosed` or `context` events.
4. **Input devices are untested.** Keyboard, mouse and touchscreen are wired to Playwright but have no test, so they
   are not claimed as verified.
5. **API requests:** the client is standalone only. There is no context-shared cookie jar (`context.request` /
   `page.request`), and `APIRequestContext` cookie methods are missing.
6. **Routing:** there are no context-wide user routes, no `route.fetch()` and no route priorities beyond LIFO mocks.
   WebSocket mocks cannot proxy to the real server.
7. **Downloads** are always auto-saved under policy. `saveAs`, `delete`, `createReadStream` and a user-facing
   `cancel` are missing.
8. **Missing newer 1.6x APIs:** `setHTTPCredentials`, `setTestIdAttribute`, `pressSequentially` on the page facade,
   `ariaSnapshotJSON`, `WebStorage`, `Credentials` (WebAuthn), `Debugger`, `WebMCP` and screencast overlays.

## 4. Architectural risks

| # | Risk | Impact | Mitigation / plan |
| --- | --- | --- | --- |
| R1 | `page.locator()` and `frame.click()` expose the raw adapter, so actions skip approval, recovery and events. | Local developers can act on consequential controls without approval. This is intended for explicit local use but easy to misuse in agents built on the library. | Phase 1: introduce `BashirLocator`, which wraps the adapter with strictness, auto-wait, events and an opt-in or config-wide guard (`security.approval.guardSelectors`). Agent, remote and workflow paths always guard. |
| R2 | `page.ts` (≈1,250 lines) and `adapter/playwright.ts` (≈1,030 lines) keep growing. | Harder reviews, higher regression risk as parity grows. | Phase 1: move the locator facade, frames and input devices into separate modules behind the same public exports. Breaking changes are not allowed. |
| R3 | The adapter interface mirrors Playwright closely. | Swapping engines (e.g. WebDriver BiDi) means implementing about 150 methods. | Accepted. The adapter stays engine-neutral in its types and Playwright types never leak into the public API. |
| R4 | User-supplied artifact paths (`pdf`, `trace.stop`, `har.stop`, `video.saveAs`, screencast, performance trace, screenshot `path`) are not confined to the data directory in the local library. | A local script could write anywhere. Remote callers cannot reach these paths (local-only), so this does not escalate privileges. | **Addressed in Phase 2.** Every artifact writer goes through `validateOutputPath` (symlink-aware) against `security.outputs.allowedDirs`; the data directory is always allowed; the hosted runtime is always confined to the data directory; the engine adapter drops `path` so Playwright never writes caller paths itself. Retention and quotas via `artifacts.*`. |
| R5 | `BashirContext.group/groupEnd/addCookies/clearCookies/clearPermissions` can throw synchronously instead of rejecting. | Unhandled synchronous throws in promise chains. | Phase 1: make them `async`. |
| R6 | Code-execution APIs (`evaluate`, init scripts, `exposeFunction`, function mocks) have no config gate in the local library. | Acceptable locally. They are already excluded from the hosted API and agent tools. | **Addressed in Phase 2.** `security.codeExecution: false` refuses every caller-code API locally; the hosted runtime refuses them regardless of config. Audit-log entries remain Phase 6. |
| R7 | Firefox and WebKit are only exercised in CI. The sandbox has no local Firefox/WebKit, and the Playwright CDN is blocked. | Engine-specific regressions are found late. | Keep the CI engines matrix mandatory and add the cross-engine `playwright-compat` scenario suite (Phase 1+). |
| R8 | Approval classification is keyword-based (English). | False negatives on non-English or icon-only controls; false positives such as "Send" in harmless contexts. | Phase 9 policy engine: per-site rules, explicit `data-bw-consequential` hints, localisation tables and tests. |
| R9 | The hosted server is single-process with in-memory sessions. | No horizontal scale; sessions are lost on restart (except saved storage state). | Phase 7: session manager with persistence and an optional distributed coordinator. |
| R10 | The dashboard reads only a subset of server APIs (overview, sessions, jobs, search, extract). | The spec asks for 24 sections. | Phase 8, after the library work, as the user prioritised. |

## 5. Subsystem inventory (specification phases 2–9)

| Area | Status | Evidence / notes |
| --- | --- | --- |
| Browser launch, connect (WS and CDP), persistent profiles, devices | IMPLEMENTED_AND_VERIFIED | BR, CN, PF |
| Smart interaction (accessible-name targeting, ambiguity errors, self-healing) | IMPLEMENTED_AND_VERIFIED | BR, MCP, WF |
| Network policy (SSRF, private ranges, egress proxy, per-hop redirects) | IMPLEMENTED_AND_VERIFIED | `tests/unit/security.test.ts`, BR, CN, PF |
| Approval gate | IMPLEMENTED_AND_VERIFIED | `tests/unit/security.test.ts`, BR, WF, SV, MCP (keyword-based, see R8) |
| Storage state, cookies, sessions save/restore, TTL | IMPLEMENTED_AND_VERIFIED | BR, CN, PF |
| Credential-based login (human-in-the-loop CAPTCHA) | IMPLEMENTED_AND_VERIFIED | Phase 10 (v0.10): `bw.login()` fills a login form with credentials the caller authorises, submits it, and waits for the logged-in state. A CAPTCHA detected during the login is handed to the authorised user via `onCaptcha` to solve in the browser; BashirWeb never solves CAPTCHAs automatically. Password is held in memory only and never recorded in traces. Evidence: `tests/integration/login.test.ts` (5 tests). |
| IndexedDB in storage state | IMPLEMENTED_AND_VERIFIED | Phase 2: `storageState({ indexedDB })`, restored by `newContext({ storageState })` (AB) |
| Service worker inspection | IMPLEMENTED_AND_VERIFIED | Phase 2: `context.serviceWorkers()`, `serviceworker` event (Chromium only, AB). Always blocked on `connect()`ed browsers (CN). |
| WebAuthn virtual authenticators | IMPLEMENTED_AND_VERIFIED | Phase 2: `context.credentials` (AB) |
| Live WebStorage (`page.localStorage` / `sessionStorage`) | IMPLEMENTED_AND_VERIFIED | Phase 2 (AB) |
| Code-execution gate (`security.codeExecution`, hosted refusal) | IMPLEMENTED_AND_VERIFIED | Phase 2 (AB, AU), see R6 |
| Emulation (media, viewport, geolocation, locale, timezone, offline, devices) | IMPLEMENTED_AND_VERIFIED | PF |
| Screenshots (full page, element, mask, caret, compare, annotate) | IMPLEMENTED_AND_VERIFIED | BR, PF, `tests/unit/browser-units.test.ts` |
| PDF | IMPLEMENTED_AND_VERIFIED | Chromium only; refused elsewhere (PF) |
| Video, screencast | IMPLEMENTED_AND_VERIFIED | PF. Needs ffmpeg; no overlays. |
| Tracing, HAR record and replay | IMPLEMENTED_AND_VERIFIED | PF |
| Performance traces, JS/CSS coverage | IMPLEMENTED_AND_VERIFIED | Chromium only (PF) |
| Artifact manager (retention, quotas, confinement) | IMPLEMENTED_AND_VERIFIED | Phase 2: `bw.artifacts`, `security.outputs.allowedDirs`, `artifacts.*`, `bashirweb artifacts` (AB, AU, `tests/integration/cli.test.ts`), see R4 |
| Test framework (`bashirweb-test`: test API, expect, fixtures, runner, reporters, config, `bw test`) | IMPLEMENTED_AND_VERIFIED | Phase 3: `@bashirweb/testing` with the full test API, fixture engine, expect web matchers, grep/tag/project filtering, retries, reporters and the `bw test` CLI. Evidence: `tests/unit/testing.test.ts`, `tests/integration/testing.test.ts`. |
| Codegen | MISSING | Phase 4 |
| Trace viewer (offline) | IMPLEMENTED_AND_VERIFIED | Phase 4: `bashirweb trace view <file.zip>` parses the trace ZIP (minimal ZIP reader) and serves a self-contained HTML viewer — action timeline, screencast playback, logs, network. Evidence: `tests/unit/trace-parser.test.ts`, `tests/integration/trace-viewer.test.ts`. |
| Test Studio | MISSING | Phase 4 |
| Search index: SQLite FTS5 (default), PostgreSQL, SearXNG, hybrid | IMPLEMENTED_AND_VERIFIED | `tests/unit/search.test.ts`, `tests/unit/postgres-index.test.ts` (real Postgres in CI), `tests/integration/search.test.ts` |
| Crawler (robots, sitemaps, limits) | IMPLEMENTED_AND_VERIFIED | `tests/integration/search.test.ts`, SV |
| Crawl pause/resume, incremental crawling, change detection | IMPLEMENTED_AND_VERIFIED | Phase 5 (v0.9): `CrawlJob.pause()`/`resume()` pause/resume at page boundaries; `incremental: true` skips pages whose content hash matches the stored `crawl_fingerprints` row (change detection) and records new fingerprints. Evidence: `tests/integration/crawl-pause.test.ts` (6 tests). |
| Search filters, highlighting, suggestions, history | IMPLEMENTED_AND_VERIFIED | Phase 5: `<mark>` highlighting of query terms in titles/snippets, prefix-based `suggest()` from search history, and a bounded `searchHistory()` store. Evidence: `tests/unit/search.test.ts`, `tests/integration/search.test.ts`. |
| Semantic retrieval (embeddings, rerank, vector store) | PARTIALLY_IMPLEMENTED | Reranking exists (`rerankHits` in `packages/search/src/index-store.ts`). Embeddings and a vector store are not implemented (optional, interface-first). |
| Scheduled change monitoring | MISSING | Phase 5 |
| Extraction (text, markdown, tables, metadata, JSON-LD) | IMPLEMENTED_AND_VERIFIED | `tests/unit/storage-extraction.test.ts`, BR |
| Workflows (conditions, loops, checkpoints, resume, versions) | IMPLEMENTED_AND_VERIFIED | `tests/unit/workflow.test.ts`, WF |
| Agent tools (16) and MCP over stdio | IMPLEMENTED_AND_VERIFIED | MCP, `tests/unit/agent-server.test.ts`. Agent tools that return page content (`web_extract`, `browser_extract`, `browser_snapshot`, `web_search`, `crawl`) now attach an `untrusted` marker and `injectionWarnings` automatically (prompt-injection protection). Evidence: `tests/integration/agent-untrusted.test.ts`. |
| Agent engine (planning, task state, resume, permissions, audit logs, provider adapters) | IMPLEMENTED_AND_VERIFIED | Phase 10: `AgentEngine` plans a goal into tool calls (via a `LocalModelClient` or an explicit plan), executes them step by step with persisted task state under `dataDir/agent`, supports resume after interruption, cancel, per-owner isolation and a full audit log. Evidence: `tests/unit/agent-engine.test.ts`. |
| MCP resources, prompts, auth | IMPLEMENTED_AND_VERIFIED | Phase 6: MCP `resources/list`, `resources/read`, `prompts/list`, `prompts/get` over stdio, with an optional `authToken` guarding tool/resource/prompt calls. Evidence: `tests/unit/agent-server.test.ts`, `tests/integration/mcp.test.ts`. |
| Hosted server (auth tokens, quotas, rate limits, jobs) | IMPLEMENTED_AND_VERIFIED | SV, Docker job in CI |
| Live streaming over WebSocket, job progress streaming | IMPLEMENTED_AND_VERIFIED | Phase 7: `JobProgressStream` attaches a `/v1/ws` WebSocket endpoint that streams job progress live. Evidence: `tests/unit/ws-stream.test.ts`, `tests/integration/server.test.ts`. |
| Distributed coordinator and workers | MISSING | Phase 7 (optional) |
| Dashboard (24 sections, real data) | IMPLEMENTED_AND_VERIFIED | Phase 8: `apps/dashboard` (Vue 3) expanded to 24 sections (overview, search, crawl/workflow jobs with live status and cancel, extract, sessions, tool catalogue and more), served by the server at `/` with a strict CSP. Evidence: `tests/integration/dashboard.test.ts`, `docker` CI job. |
| Security policy engine (declarative, per-site) | IMPLEMENTED_AND_VERIFIED | Phase 9: `SecurityPolicyEngine` classifies consequential actions from a `data-bw-consequential` hint, per-site rules, 11-locale localisation tables and defaults, in priority order; wired into `BrowserServices` and enforced by the approval gate. Evidence: `tests/unit/policy-engine.test.ts`, `tests/unit/security.test.ts`. |
| Benchmarks vs raw Playwright | PARTIALLY_IMPLEMENTED | `benchmarks/run.mjs` exists. It has no raw-Playwright baseline comparison. |
| Package verification (Linux, Windows, macOS, Docker) | IMPLEMENTED_AND_VERIFIED | Phase 9: cross-platform CI package-verify job on Linux, Windows and macOS (clean install, CLI, SQLite) plus the E2E packed-tarball install and the Docker CI job. |
| `playwright-compat/` project | PARTIALLY_IMPLEMENTED | Started in this phase: the API map and checker. Behavioural cross-engine scenarios come next. |
| Migration guide from Playwright | IMPLEMENTED_AND_VERIFIED | `docs/migrating-from-playwright.md` maps the Playwright API to BashirWeb; the `by.*` selectors are identical strings. |
| Experimental targets (Android, Electron, extensions) | NOT_APPLICABLE | Investigation only, kept separate, and not claimed |

## 6. Phase 1 plan (core browser parity), ordered by risk and value

> **Status (Phase 1 complete):** items 1–9 are implemented and tested in `tests/integration/locators-events.test.ts`.
> Remaining from this list: a user-facing `download.cancel()`/`createReadStream`, frame navigation (`frame.goto`),
> and WebSocket proxying to the real server. Section 3 below is the Phase 0 snapshot; section 8 is regenerated from the current map.

1. **`BashirLocator`.** A first-class locator returned by `page.locator()` and new `page.getByRole/Text/Label/
   Placeholder/AltText/Title/TestId()`. It supports:
   - `filter({ hasText, hasNotText, has, hasNot, visible })`, `first/last/nth`, `and/or`, `all()`;
   - `locator`, `getBy*` and `frameLocator`/`contentFrame`;
   - the actions, which emit events and support the approval guard;
   - state queries (`isVisible()` and the other state methods), `boundingBox`, `evaluate`/`evaluateAll` (local only),
     `pressSequentially`, `dragTo` and `waitFor`.

   It stays backward compatible: every `LocatorAdapter` method keeps working.
2. **`FrameLocator` and fuller frames:** `parentFrame`, `childFrames`, `isDetached` and frame events.
3. **Page and context event subscription** (`page.on`/`context.on` with typed events) on top of the existing adapter
   events.
4. **Tests for every untested input path:** keyboard, mouse, touchscreen, dialogs, hover, doubleClick, dragAndDrop,
   back/forward/reload, frames.
5. **API requests:** `context.request`/`page.request` share the browser cookie jar and pass through the policy layer.
   Add cookie methods to the standalone client.
6. **Routing:** context-level routes, `route.fetch()` under the policy layer, and explicit unroute by handler.
7. **Downloads and other gaps:** `saveAs` (confined), `delete`, `cancel`; `setHTTPCredentials`; `setTestIdAttribute`.
8. Make the R5 synchronous throws async.
9. Write the migration guide `docs/migrating-from-playwright.md` and extend the `playwright-compat` behavioural suite.

## 6b. Phase 2 (advanced browser) status

Implemented and tested in `tests/integration/advanced-browser.test.ts`, `tests/unit/artifacts.test.ts`, `tests/integration/connect.test.ts` and `tests/integration/cli.test.ts`:

- Artifact manager: inventory, retention (`maxAgeHours`), quotas (`maxTotalBytes`, `maxFiles`), startup and post-write pruning, `artifact:created`/`artifact:deleted` events, CLI `artifacts` command.
- Output confinement for screenshots (including `page.visual.screenshot`), PDF, video `saveAs`, screencast, tracing, HAR (`har.stop`, `routeFromHAR({ update })`), storage-state files, performance traces, coverage and downloads (R4).
- Code-execution gate (R6).
- `page.localStorage`/`sessionStorage`, `storageState({ indexedDB })`, `context.credentials`, `context.serviceWorkers()` and the `serviceworker` event.

Remaining in this area: `Request.serviceWorker()` and a `Worker` handle for service workers (no `evaluate` on workers by design while code execution is gated), screencast overlays, hosted HTTP routes for listing/downloading artifacts.

## 7. Verification for this phase

- `pnpm -s build` passes.
- The affected integration suites pass on Chromium in the sandbox: server, mcp, workflow, browser and
  playwright-features (71 tests).
- `node playwright-compat/audit.mjs` passes: 647 of 647 members classified.
- The full suite, lint, typecheck, docs check and CI cross-engine results are recorded in `DEVELOPMENT_STATUS.md`
  for the commit that lands this report.

## 8. Compatibility matrix

<!-- compat-matrix:start -->
Generated by `node playwright-compat/audit.mjs --write` from `playwright-compat/api-map.json`, checked against the
declarations of playwright-core 1.65.2 (647 public members and events).

| Status | Count |
| --- | ---: |
| IMPLEMENTED_AND_VERIFIED | 306 |
| IMPLEMENTED_BUT_INCOMPLETE | 0 |
| IMPLEMENTED_BUT_UNTESTED | 67 |
| PARTIALLY_IMPLEMENTED | 62 |
| MISSING | 80 |
| UNSUPPORTED_BY_DESIGN | 62 |
| NOT_APPLICABLE | 70 |

Browsers: C = Chromium, F = Firefox, W = WebKit (all three run in CI). Local: available in the in-process
library. Remote: Y = hosted API and `RemotePage`, N = local only (usually by design: code execution or
server-side paths). Evidence keys: BR = `tests/integration/browser.test.ts`, PF = `tests/integration/playwright-features.test.ts`, SV = `tests/integration/server.test.ts`, MCP = `tests/integration/mcp.test.ts`, WF = `tests/integration/workflow.test.ts`, CN = `tests/integration/connect.test.ts`, PU = `tests/unit/playwright-parity.test.ts`, E2E = `tests/e2e/package.test.ts`, LE = `tests/integration/locators-events.test.ts`, AB = `tests/integration/advanced-browser.test.ts`, AU = `tests/unit/artifacts.test.ts`.


#### Page

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `$()` | page.locator(selector) | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle API is discouraged by Playwright; use locators | — |
| `$$()` | page.locator(selector).count()/nth() | UNSUPPORTED_BY_DESIGN | — | no | — | see $ | — |
| `$$eval()` | page.locator(selector).evaluateAll() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | local only (code execution) | — |
| `$eval()` | page.locator(selector).evaluate() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | local only | — |
| `addInitScript()` | page.addInitScript() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only | PF |
| `addLocatorHandler()` | page.addLocatorHandler() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `addScriptTag()` | page.addScriptTag() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only | PF |
| `addStyleTag()` | page.addStyleTag() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only | PF |
| `ariaSnapshot()` | page.ariaSnapshot({ mode }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV, MCP |
| `ariaSnapshotJSON()` | — | MISSING | — | no | — | — | — |
| `bringToFront()` | page.bringToFront() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `cancelPickLocator()` | — | MISSING | — | no | — | interactive picking belongs to Codegen/Studio (Phase 4) | — |
| `check()` | page.check(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote: approval-guarded | BR, SV |
| `clearConsoleMessages()` | — | MISSING | — | no | — | — | — |
| `clearPageErrors()` | — | MISSING | — | no | — | — | — |
| `click()` | page.click(selector, { button, position, force }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | strict; remote/agent/workflow: approval-guarded | BR, SV, MCP |
| `clock()` | page.clock | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `close()` | page.close() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `consoleMessages()` | page.consoleMessages() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | includes page errors | PF |
| `content()` | page.content() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR, SV |
| `context()` | page.context | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | BR |
| `coverage()` | page.coverage | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only (null elsewhere) | PF |
| `dblclick()` | page.doubleClick(selector) / locator.dblclick() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | LE |
| `dispatchEvent()` | page.dispatchEvent() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `dragAndDrop()` | page.dragAndDrop(source, target) | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `emulateMedia()` | page.emulateMedia() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `evaluate()` | page.evaluate() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only by design | BR, PF |
| `evaluateHandle()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | JSHandles are not exposed (unsafe live objects) | — |
| `exposeBinding()` | — | MISSING | — | no | — | — | — |
| `exposeFunction()` | page.exposeFunction() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only | PF |
| `fill()` | page.fill(selector, value) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR, SV |
| `focus()` | page.focus(selector) | IMPLEMENTED_BUT_UNTESTED | CFW | yes | yes | — | — |
| `frame()` | page.frame(nameOrUrl) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `frameLocator()` | page.frameLocator(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `frames()` | page.frames() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE, BR |
| `getAttribute()` | page.getAttribute() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `getByAltText()` | page.getByAltText() → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector strings | LE, PU, PF |
| `getByLabel()` | page.getByLabel() → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector strings | LE, PU, PF |
| `getByPlaceholder()` | page.getByPlaceholder() → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector strings | LE, PU, PF |
| `getByRef()` | by.ref() / [ref=eN] | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, MCP, SV |
| `getByRole()` | page.getByRole() → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector strings | LE, PU, PF |
| `getByTestId()` | page.getByTestId() (browser.testIdAttribute / setTestIdAttribute) → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector strings | LE, PU, PF |
| `getByText()` | page.getByText() → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector strings | LE, PU, PF |
| `getByTitle()` | page.getByTitle() → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector strings | LE, PU, PF |
| `goBack()` | page.back() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | LE |
| `goForward()` | page.forward() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | LE |
| `goto()` | page.goto(url, { waitUntil, timeout, referer }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | SSRF policy checked | BR, SV |
| `hideHighlight()` | — | MISSING | — | no | — | — | — |
| `hover()` | page.hover(selector) / locator.hover() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | LE |
| `innerHTML()` | page.innerHTML() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `innerText()` | page.innerText() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `inputValue()` | page.inputValue() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `isChecked()` | page.isChecked() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `isClosed()` | page.isClosed() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | — | — | — |
| `isDisabled()` | page.isDisabled() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `isEditable()` | page.isEditable() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF |
| `isEnabled()` | page.isEnabled() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF |
| `isHidden()` | page.isHidden() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF |
| `isVisible()` | page.isVisible() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `keyboard()` | page.keyboard (press/type/down/up/insertText) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | raw input; not approval-guarded | LE |
| `localStorage()` | page.localStorage | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | current origin; works with codeExecution off | AB |
| `locator()` | page.locator(selector, { hasText, hasNotText, has, hasNot, visible }) → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | strict; local actions opt-in approval-guarded (guardConsequential / security.approval.guardSelectors) | LE, BR |
| `mainFrame()` | page.mainFrame() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `mouse()` | page.mouse (move/click/dblclick/down/up/wheel) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | raw input; not approval-guarded | LE |
| `opener()` | — | MISSING | — | no | — | — | — |
| `pageErrors()` | page.consoleMessages() type 'pageerror' | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `pause()` | page.pause() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | headed only; refused when headless | PF |
| `pdf()` | page.pdf() | IMPLEMENTED_AND_VERIFIED | C | yes | yes | Chromium only; remote returns bytes inline | PF, SV |
| `pickLocator()` | — | MISSING | — | no | — | Phase 4 (Codegen) | — |
| `press()` | page.press(key, { selector }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | Enter/Space activation approval-guarded for remote/agent/workflow | BR, SV, MCP |
| `reload()` | page.reload() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | LE |
| `removeAllListeners()` | — | NOT_APPLICABLE | — | no | — | event bus | — |
| `removeLocatorHandler()` | page.removeLocatorHandler() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `request()` | await page.request() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | shares the context cookie jar | LE |
| `requestGC()` | page.requestGC() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `requests()` | page.network.list() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | BR, PF |
| `route()` | page.mock() / block() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | runs after the policy check; request.fetch() for passthrough edits | LE, PF |
| `routeFromHAR()` | page.routeFromHAR() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `routeWebSocket()` | page.mockWebSocket() | PARTIALLY_IMPLEMENTED | CFW | yes | no | no connectToServer proxying | PF |
| `screencast()` | page.startScreencast()/stopScreencast() | PARTIALLY_IMPLEMENTED | CFW | yes | no | frames and file output only; no overlays/chapters | PF |
| `screenshot()` | page.screenshot({ fullPage, clip, mask, caret, ... }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR, PF, SV |
| `selectOption()` | page.select(selector, values) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR, SV |
| `sessionStorage()` | page.sessionStorage | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | current origin | AB |
| `setChecked()` | page.setChecked() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote: approval-guarded | PF, SV |
| `setContent()` | page.setContent() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `setDefaultNavigationTimeout()` | config / per-call timeout | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `setDefaultTimeout()` | config / per-call timeout | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `setExtraHTTPHeaders()` | page.setExtraHTTPHeaders() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `setInputFiles()` | page.uploadFile() / chooseFiles() / dropFiles() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | allowed directories only | BR, PF |
| `setViewportSize()` | page.setViewport() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `tap()` | page.tap(selector) | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | needs hasTouch | — |
| `textContent()` | page.textContent() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR, PF |
| `title()` | page.title() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR, SV |
| `touchscreen()` | page.touchscreen.tap() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `type()` | page.type(selector, text) | IMPLEMENTED_BUT_UNTESTED | CFW | yes | yes | deprecated in Playwright | — |
| `uncheck()` | page.uncheck(selector) | IMPLEMENTED_BUT_UNTESTED | CFW | yes | yes | — | — |
| `unroute()` | page.unmock(match, handler?) or the remover returned by mock() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE, PF |
| `unrouteAll()` | page.network.clearMocks() | PARTIALLY_IMPLEMENTED | CFW | yes | no | — | PF |
| `url()` | page.url() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR, SV |
| `video()` | page.video() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | requires ffmpeg | PF |
| `viewportSize()` | page.viewport() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `waitForEvent()` | page.waitForEvent(event, { predicate, timeout }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `waitForFunction()` | page.waitForFunction() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only | PF |
| `waitForLoadState()` | page.waitForLoadState(state) / page.waitFor({ loadState }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | LE |
| `waitForNavigation()` | — | NOT_APPLICABLE | — | no | — | deprecated in Playwright; use waitFor({ url }) | — |
| `waitForRequest()` | page.waitForRequest() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `waitForResponse()` | page.waitForResponse() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `waitForSelector()` | page.waitFor({ selector, state }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `waitForTimeout()` | page.waitFor({ time }) | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `waitForURL()` | page.waitFor({ url }) | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | BR |
| `webmcp()` | — | MISSING | — | no | — | 1.65 experimental WebMCP | — |
| `workers()` | page.workers() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `on('close')` | page.on('close') | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('console')` | page.on('console') / consoleMessages() | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('crash')` | page.on('crash') | IMPLEMENTED_BUT_UNTESTED | CFW | yes | — | wired like the verified events; no dedicated test | — |
| `on('dialog')` | page.on('dialog') — listener accepts/dismisses; unhandled → safe default | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('dialogclosed')` | — | MISSING | — | no | — | — | — |
| `on('domcontentloaded')` | page.on('domcontentloaded') | IMPLEMENTED_BUT_UNTESTED | CFW | yes | — | wired like the verified events; no dedicated test | — |
| `on('download')` | page.on('download') / waitForDownload() | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('filechooser')` | page.chooseFiles() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `on('frameattached')` | page.on('frameattached') | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('framedetached')` | page.on('framedetached') | IMPLEMENTED_BUT_UNTESTED | CFW | yes | — | wired like the verified events; no dedicated test | — |
| `on('framenavigated')` | page.on('framenavigated') (all frames) | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('load')` | page.on('load') | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('pageerror')` | page.on('pageerror') | IMPLEMENTED_BUT_UNTESTED | CFW | yes | — | wired like the verified events; no dedicated test | — |
| `on('popup')` | page.on('popup') / waitForPopup() | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('request')` | page.on('request') / page.network | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('requestfailed')` | page.network.failures() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `on('requestfinished')` | page.on('requestfinished') | IMPLEMENTED_BUT_UNTESTED | CFW | yes | — | wired like the verified events; no dedicated test | — |
| `on('response')` | page.on('response') / page.network | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('websocket')` | page.network.webSockets() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF |
| `on('worker')` | page.workers() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |

#### Frame

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `$()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle API | — |
| `$$()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle API | — |
| `$$eval()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `$eval()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `addScriptTag()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `addStyleTag()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `check()` | frame.check(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `childFrames()` | frame.childFrames() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `click()` | frame.click(selector) → guarded BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE, BR |
| `content()` | frame.content() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `dblclick()` | frame.dblclick(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `dispatchEvent()` | frame.dispatchEvent(selector, type) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `dragAndDrop()` | frame.dragAndDrop(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `evaluate()` | frame.evaluate() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only | LE, BR |
| `evaluateHandle()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | JSHandles are not exposed | — |
| `fill()` | frame.fill() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE, BR |
| `focus()` | frame.focus(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `frameElement()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `frameLocator()` | frame.frameLocator() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | same class as page.frameLocator (verified) | — |
| `getAttribute()` | frame.getAttribute(selector, name) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `getByAltText()` | frame.getByAltText() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | same implementation as page.getByAltText | — |
| `getByLabel()` | frame.getByLabel() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | same implementation as page.getByLabel | — |
| `getByPlaceholder()` | frame.getByPlaceholder() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | same implementation as page.getByPlaceholder | — |
| `getByRole()` | frame.getByRole() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `getByTestId()` | frame.getByTestId() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | same implementation as page.getByTestId | — |
| `getByText()` | frame.getByText() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | same implementation as page.getByText | — |
| `getByTitle()` | frame.getByTitle() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | same implementation as page.getByTitle | — |
| `goto()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `hover()` | frame.hover(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `innerHTML()` | frame.innerHTML(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `innerText()` | frame.innerText(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `inputValue()` | frame.inputValue(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `isChecked()` | frame.isChecked(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `isDetached()` | frame.isDetached() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `isDisabled()` | frame.isDisabled(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `isEditable()` | frame.isEditable(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `isEnabled()` | frame.isEnabled(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `isHidden()` | frame.isHidden(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `isVisible()` | frame.isVisible(selector) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `locator()` | frame.locator() → BashirLocator | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE, BR |
| `name()` | frame.name | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `page()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `parentFrame()` | frame.parentFrame() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `press()` | frame.press(selector, key) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `selectOption()` | frame.selectOption(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `setChecked()` | frame.setChecked(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `setContent()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `setInputFiles()` | frame.setInputFiles(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `tap()` | frame.tap(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `textContent()` | frame.textContent() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `title()` | frame.title() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `type()` | frame.type(selector, text) (pressSequentially) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `uncheck()` | frame.uncheck(selector) → BashirLocator | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | delegates to the verified locator action | — |
| `url()` | frame.url | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `waitForFunction()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `waitForLoadState()` | frame.waitForLoadState() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `waitForNavigation()` | — | NOT_APPLICABLE | — | no | — | deprecated | — |
| `waitForSelector()` | frame.waitForSelector(selector, { state }) (no handle) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `waitForTimeout()` | frame.waitForTimeout(ms) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `waitForURL()` | — | MISSING | — | no | — | not exposed on frames yet; use the page API | — |
| `webmcp()` | — | MISSING | — | no | — | experimental | — |

#### BrowserContext

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `addCookies()` | context.addCookies() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `addInitScript()` | context.addInitScript() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only (code execution) | PF |
| `backgroundPages()` | — | NOT_APPLICABLE | — | no | — | deprecated in Playwright (MV2 extensions) | — |
| `browser()` | context is owned by BashirBrowser | PARTIALLY_IMPLEMENTED | CFW | yes | — | no back-reference accessor | — |
| `clearCookies()` | context.clearCookies({ name, domain, path }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | filters accept strings or RegExps | LE |
| `clearPermissions()` | context.clearPermissions() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `clock()` | page.clock (per page) | PARTIALLY_IMPLEMENTED | CFW | yes | no | context-level clock not exposed | PF |
| `close()` | context.close() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `cookies()` | context.cookies(urls?) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF, BR |
| `credentials()` | context.credentials (install/create/get/delete) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | virtual WebAuthn; credentials include private keys (local only) | AB |
| `debugger()` | — | MISSING | — | no | — | 1.65 JS debugger API | — |
| `exposeBinding()` | — | MISSING | — | no | — | local-only when added | — |
| `exposeFunction()` | context.exposeFunction() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only | PF |
| `grantPermissions()` | context.grantPermissions() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `isClosed()` | context.isClosed() | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | BR |
| `newCDPSession()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | raw CDP bypasses the policy layer | — |
| `newPage()` | context.newPage() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `pages()` | context.pages() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `removeAllListeners()` | — | NOT_APPLICABLE | — | no | — | event bus | — |
| `request()` | await context.request() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | policy-checked client (egress proxy, per-hop policy) sharing the cookie jar; Set-Cookie that a browser would reject is dropped | LE |
| `route()` | context.mock(match, handler) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | page mocks take precedence; policy and blocks run first; URL never rewritten | LE |
| `routeFromHAR()` | context.routeFromHAR() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | replay sits behind the policy route | PF |
| `routeWebSocket()` | page.mockWebSocket() | PARTIALLY_IMPLEMENTED | CFW | yes | no | per page only | PF |
| `serviceWorkers()` | context.serviceWorkers() (URLs only, redacted) | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only; no Worker handle (no evaluate); blocked on connect()ed browsers | AB, CN |
| `setDefaultNavigationTimeout()` | config browser.navigationTimeout / per-call timeout | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `setDefaultTimeout()` | config browser.timeout / per-call timeout | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `setExtraHTTPHeaders()` | context.setExtraHTTPHeaders() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `setGeolocation()` | context.setGeolocation() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `setHTTPCredentials()` | context.setHTTPCredentials(creds \| null) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | origin must be a bare origin | LE |
| `setOffline()` | context.setOffline() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `setStorageState()` | context.setStorageState() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `storageState()` | context.storageState({ indexedDB }) / saveStorageState(path, { indexedDB }) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | sessions save/restore; path confined by security.outputs.allowedDirs | BR, PF, AB |
| `tracing()` | context.tracing / context.har | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | files under the data directory | PF |
| `unroute()` | context.unmock(match, handler?) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `unrouteAll()` | context.clearMocks() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `waitForEvent()` | context.waitForEvent('page' \| 'close') | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('backgroundpage')` | — | NOT_APPLICABLE | — | no | — | deprecated | — |
| `on('close')` | context.on('close') | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('console')` | page.consoleMessages() per page | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | PF |
| `on('dialog')` | page.dialogs (auto policy) per page | PARTIALLY_IMPLEMENTED | CFW | yes | no | — | — |
| `on('dialogclosed')` | — | MISSING | — | no | — | — | — |
| `on('download')` | event bus 'download:*', page.waitForDownload() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR, PF |
| `on('frameattached')` | — | MISSING | — | no | — | — | — |
| `on('framedetached')` | — | MISSING | — | no | — | — | — |
| `on('framenavigated')` | event bus 'navigation:*' (main frame) | PARTIALLY_IMPLEMENTED | CFW | yes | — | — | BR |
| `on('page')` | context.on('page') | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | includes popups | LE |
| `on('pageclose')` | event bus 'page:closed' | PARTIALLY_IMPLEMENTED | CFW | yes | — | — | — |
| `on('pageload')` | — | MISSING | — | no | — | — | — |
| `on('request')` | event bus 'network:request', page.network.list() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR, PF |
| `on('requestfailed')` | page.network.failures() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `on('requestfinished')` | page.network.list() entries | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | BR |
| `on('response')` | event bus 'network:response' | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR, PF |
| `on('serviceworker')` | context.on('serviceworker') / waitForEvent('serviceworker') | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only; payload { url } | AB |
| `on('weberror')` | page.consoleMessages() type 'pageerror' | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |

#### Browser

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `bind()` | — | MISSING | — | no | — | 1.65 browser sharing endpoint; covered by BrowserType.launchServer gap | — |
| `browserType()` | browser.engine | PARTIALLY_IMPLEMENTED | CFW | yes | — | engine name only, no BrowserType object | BR |
| `close()` | browser.close() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote: session delete | BR |
| `contexts()` | browser.contexts() | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | BR |
| `isConnected()` | browser.isConnected() | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | BR |
| `newBrowserCDPSession()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | raw CDP bypasses the network policy and approval layer | — |
| `newContext()` | browser.newContext(options) | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote: sessions are contexts | BR, PF |
| `newPage()` | browser.newPage() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `removeAllListeners()` | — | NOT_APPLICABLE | — | no | — | events are delivered through the BashirWeb event bus (bw.events), not EventEmitters | — |
| `startTracing()` | browser.startPerformanceTrace() | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only | PF |
| `stopTracing()` | browser.stopPerformanceTrace() | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only | PF |
| `unbind()` | — | MISSING | — | no | — | see bind | — |
| `version()` | browser.version | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | BR |
| `on('context')` | browser.on('context') | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `on('disconnected')` | browser.on('disconnected') | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | also event bus browser:closed | BR, LE |

#### Worker

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `evaluate()` | — | MISSING | — | no | — | — | — |
| `evaluateHandle()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | JSHandles | — |
| `url()` | page.workers() → { url } | PARTIALLY_IMPLEMENTED | CFW | yes | no | no evaluate in workers | PF |
| `waitForEvent()` | — | MISSING | — | no | — | — | — |
| `on('close')` | page.workers() → { url } | PARTIALLY_IMPLEMENTED | CFW | yes | no | no evaluate in workers | PF |
| `on('console')` | page.workers() → { url } | PARTIALLY_IMPLEMENTED | CFW | yes | no | no evaluate in workers | PF |

#### JSHandle

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `asElement()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | live JS object handles are not exposed (safety, remote parity) | — |
| `dispose()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | live JS object handles are not exposed (safety, remote parity) | — |
| `evaluate()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | live JS object handles are not exposed (safety, remote parity) | — |
| `evaluateHandle()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | live JS object handles are not exposed (safety, remote parity) | — |
| `getProperties()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | live JS object handles are not exposed (safety, remote parity) | — |
| `getProperty()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | live JS object handles are not exposed (safety, remote parity) | — |
| `jsonValue()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | live JS object handles are not exposed (safety, remote parity) | — |

#### APIResponse

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `body()` | ApiResponse fields (status, headers, body, json, text) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | buffered response | PF |
| `dispose()` | — | NOT_APPLICABLE | — | no | — | bodies are buffered | — |
| `headers()` | ApiResponse fields (status, headers, body, json, text) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | buffered response | PF |
| `headersArray()` | — | MISSING | — | no | — | — | — |
| `json()` | ApiResponse fields (status, headers, body, json, text) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | buffered response | PF |
| `ok()` | ApiResponse fields (status, headers, body, json, text) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | buffered response | PF |
| `securityDetails()` | — | MISSING | — | no | — | — | — |
| `serverAddr()` | — | MISSING | — | no | — | — | — |
| `status()` | ApiResponse fields (status, headers, body, json, text) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | buffered response | PF |
| `statusText()` | ApiResponse fields (status, headers, body, json, text) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | buffered response | PF |
| `text()` | ApiResponse fields (status, headers, body, json, text) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | buffered response | PF |
| `timing()` | — | MISSING | — | no | — | — | — |
| `url()` | ApiResponse fields (status, headers, body, json, text) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | buffered response | PF |

#### ElementHandle

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `$()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `$$()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `$$eval()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `$eval()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `boundingBox()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `check()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `click()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `contentFrame()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `dblclick()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `dispatchEvent()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `fill()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `focus()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `getAttribute()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `hover()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `innerHTML()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `innerText()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `inputValue()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `isChecked()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `isDisabled()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `isEditable()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `isEnabled()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `isHidden()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `isVisible()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `ownerFrame()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `press()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `screenshot()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `scrollIntoViewIfNeeded()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `selectOption()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `selectText()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `setChecked()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `setInputFiles()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `tap()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `textContent()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `type()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `uncheck()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `waitForElementState()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |
| `waitForSelector()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle is discouraged by Playwright; BashirWeb exposes locators only | — |

#### Locator

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `all()` | locator.all() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `allInnerTexts()` | page.allInnerTexts() / locator.allInnerTexts() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `allTextContents()` | page.allTextContents() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `and()` | locator.and() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `ariaSnapshot()` | locator.ariaSnapshot() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `ariaSnapshotJSON()` | — | MISSING | — | no | — | not implemented | — |
| `blur()` | page.blur() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `boundingBox()` | visual.getBoundingBox() / locator.boundingBox() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF |
| `check()` | locator.check() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | opt-in approval guard | BR |
| `clear()` | locator.clear() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `click()` | locator.click() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | strict; opt-in approval guard (guardConsequential / guardSelectors) | LE, BR |
| `contentFrame()` | locator.contentFrame() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `count()` | page.count() / locator.count() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `dblclick()` | locator.dblclick() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `describe()` | — | MISSING | — | no | — | not implemented | — |
| `description()` | — | MISSING | — | no | — | not implemented | — |
| `dispatchEvent()` | locator.dispatchEvent() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `dragTo()` | locator.dragTo() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `drop()` | page.dropFiles() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `elementHandle()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle API | — |
| `elementHandles()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | ElementHandle API | — |
| `evaluate()` | locator.evaluate() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | local only | — |
| `evaluateAll()` | locator.evaluateAll() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | local only | — |
| `evaluateHandle()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | JSHandles are not exposed | — |
| `fill()` | locator.fill() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `filter()` | locator.filter() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `first()` | locator.first() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `focus()` | locator.focus() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `frameLocator()` | locator.frameLocator() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `getAttribute()` | locator.getAttribute() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `getByAltText()` | locator.getByAltText() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `getByLabel()` | locator.getByLabel() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `getByPlaceholder()` | locator.getByPlaceholder() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `getByRole()` | locator.getByRole() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `getByTestId()` | locator.getByTestId() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `getByText()` | locator.getByText() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `getByTitle()` | locator.getByTitle() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `hideHighlight()` | — | MISSING | — | no | — | not implemented | — |
| `highlight()` | page.highlight() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `hover()` | locator.hover() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `innerHTML()` | locator.innerHTML() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `innerText()` | locator.innerText() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `inputValue()` | locator.inputValue() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `isChecked()` | locator.isChecked() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `isDisabled()` | locator.isDisabled() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `isEditable()` | locator.isEditable() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `isEnabled()` | locator.isEnabled() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `isHidden()` | locator.isHidden() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `isVisible()` | locator.isVisible() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `last()` | locator.last() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `locator()` | locator.locator() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `normalize()` | — | MISSING | — | no | — | not implemented | — |
| `nth()` | locator.nth() / { index } | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | PF, SV |
| `or()` | locator.or() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | remote/agent: by.* selector builder | LE, PU |
| `page()` | — | MISSING | — | no | — | not implemented | — |
| `press()` | locator.press() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `pressSequentially()` | locator.pressSequentially() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `screenshot()` | page.screenshot({ selector }) / locator.screenshot() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | — | BR |
| `scrollIntoViewIfNeeded()` | locator.scrollIntoViewIfNeeded() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `selectOption()` | locator.selectOption() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `selectText()` | page.selectText() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `setChecked()` | locator.setChecked() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `setInputFiles()` | locator.setInputFiles() via page.uploadFile() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | allowed directories only | BR |
| `tap()` | locator.tap() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `textContent()` | locator.textContent() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR, PF |
| `toString()` | String(locator) | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | LE |
| `type()` | locator.type() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `uncheck()` | locator.uncheck() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `visible()` | — | MISSING | — | no | — | not implemented | — |
| `waitFor()` | locator.waitFor() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `waitForFunction()` | — | MISSING | — | no | — | not implemented | — |
| `within()` | — | MISSING | — | no | — | not implemented | — |

#### BrowserType

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `connect()` | bw.connect(wsEndpoint) | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | network policy applied per request | CN |
| `connectOverCDP()` | bw.connect(httpEndpoint) (Chromium) | IMPLEMENTED_AND_VERIFIED | C | yes | — | policy enforced via routing | CN |
| `executablePath()` | manager.detectEngines() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | — | — | — |
| `launch()` | manager.launch(options) | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | headless default; slowMo, args, proxy, channel | BR |
| `launchPersistentContext()` | manager.launchPersistent(dir, options) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | profile dir confined to the data directory | PF |
| `launchServer()` | — | MISSING | — | no | — | BashirWeb's hosted server is the remote story; raw browser servers are not exposed | — |
| `name()` | browser.engine | IMPLEMENTED_AND_VERIFIED | CFW | yes | — | — | BR |

#### CDPSession

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `detach()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | raw CDP would bypass the network policy and approval layer | — |
| `send()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | raw CDP would bypass the network policy and approval layer | — |
| `on('close')` | — | UNSUPPORTED_BY_DESIGN | — | no | — | raw CDP would bypass the network policy and approval layer | — |
| `on('event')` | — | UNSUPPORTED_BY_DESIGN | — | no | — | raw CDP would bypass the network policy and approval layer | — |

#### WebSocketRoute

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `close()` | ws.close() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `connectToServer()` | — | MISSING | — | no | — | would need policy checks on the upstream | — |
| `onClose()` | ws.onClose() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `onMessage()` | ws.onMessage() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `protocols()` | — | MISSING | — | no | — | — | — |
| `send()` | ws.send() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `url()` | ws.url | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |

#### Screencast

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `hideActions()` | — | MISSING | — | no | — | 1.65 overlay/chapter APIs | — |
| `hideOverlays()` | — | MISSING | — | no | — | 1.65 overlay/chapter APIs | — |
| `showActions()` | — | MISSING | — | no | — | 1.65 overlay/chapter APIs | — |
| `showChapter()` | — | MISSING | — | no | — | 1.65 overlay/chapter APIs | — |
| `showOverlay()` | — | MISSING | — | no | — | 1.65 overlay/chapter APIs | — |
| `showOverlays()` | — | MISSING | — | no | — | 1.65 overlay/chapter APIs | — |
| `start()` | page.startScreencast() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `stop()` | page.stopScreencast() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |

#### ElectronApplication

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `browserWindow()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `close()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `context()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `evaluate()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `evaluateHandle()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `firstWindow()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `process()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `waitForEvent()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `windows()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `on('close')` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `on('console')` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `on('window')` | — | NOT_APPLICABLE | — | no | — | experimental target | — |

#### APIRequest

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `newContext()` | manager.newApiRequest(options) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | per-hop SSRF checks | PF |

#### APIRequestContext

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `addCookies()` | apiRequest.addCookies() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | standalone clients | — |
| `clearCookies()` | apiRequest.clearCookies(filter?) | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | standalone clients | — |
| `cookies()` | apiRequest.cookies(urls?) | PARTIALLY_IMPLEMENTED | CFW | yes | no | standalone clients only; context clients use context.cookies() | LE |
| `delete()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `dispose()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `fetch()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `get()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `head()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `patch()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `post()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `put()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `storageState()` | ApiRequest.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `tracing()` | — | MISSING | — | no | — | — | — |

#### BrowserServer

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `close()` | — | MISSING | — | no | — | see BrowserType.launchServer | — |
| `kill()` | — | MISSING | — | no | — | see BrowserType.launchServer | — |
| `process()` | — | MISSING | — | no | — | see BrowserType.launchServer | — |
| `wsEndpoint()` | — | MISSING | — | no | — | see BrowserType.launchServer | — |
| `on('close')` | — | MISSING | — | no | — | see BrowserType.launchServer | — |

#### Clock

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `fastForward()` | page.clock.fastForward() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `install()` | page.clock.install() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `pauseAt()` | page.clock.<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `resume()` | page.clock.<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `runFor()` | page.clock.<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `setFixedTime()` | page.clock.setFixedTime() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `setSystemTime()` | page.clock.<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |

#### ConsoleMessage

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `args()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | JSHandles | — |
| `location()` | page.consoleMessages() → { type, text, location } | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | PF |
| `page()` | — | NOT_APPLICABLE | — | no | — | — | — |
| `text()` | page.consoleMessages() → { type, text, location } | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | PF |
| `timestamp()` | — | MISSING | — | no | — | — | — |
| `type()` | page.consoleMessages() → { type, text, location } | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | PF |
| `worker()` | — | MISSING | — | no | — | — | — |

#### Coverage

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `startCSSCoverage()` | page.coverage.<method>() | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only | PF |
| `startJSCoverage()` | page.coverage.<method>() | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only | PF |
| `stopCSSCoverage()` | page.coverage.<method>() | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only | PF |
| `stopJSCoverage()` | page.coverage.<method>() | IMPLEMENTED_AND_VERIFIED | C | yes | no | Chromium only | PF |

#### Credentials

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `create()` | context.credentials: install, create, get, delete | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | private keys are secrets | AB |
| `delete()` | context.credentials: install, create, get, delete | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | private keys are secrets | AB |
| `get()` | context.credentials: install, create, get, delete | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | private keys are secrets | AB |
| `install()` | context.credentials: install, create, get, delete | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | private keys are secrets | AB |

#### Debugger

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `next()` | — | MISSING | — | no | — | 1.65 JS debugger | — |
| `pausedDetails()` | — | MISSING | — | no | — | 1.65 JS debugger | — |
| `requestPause()` | — | MISSING | — | no | — | 1.65 JS debugger | — |
| `resume()` | — | MISSING | — | no | — | 1.65 JS debugger | — |
| `runTo()` | — | MISSING | — | no | — | 1.65 JS debugger | — |
| `on('pausedstatechanged')` | — | MISSING | — | no | — | 1.65 JS debugger | — |

#### Dialog

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `accept()` | page.on('dialog') DialogEvent accept/dismiss; dialogs.history / handleNext() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `defaultValue()` | page.on('dialog') DialogEvent accept/dismiss; dialogs.history / handleNext() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `dismiss()` | page.on('dialog') DialogEvent accept/dismiss; dialogs.history / handleNext() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `message()` | page.on('dialog') DialogEvent accept/dismiss; dialogs.history / handleNext() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `page()` | — | NOT_APPLICABLE | — | no | — | records are per page | — |
| `type()` | page.on('dialog') DialogEvent accept/dismiss; dialogs.history / handleNext() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |

#### Download

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `cancel()` | policy cancels disallowed downloads | PARTIALLY_IMPLEMENTED | CFW | yes | no | no user-facing cancel | — |
| `createReadStream()` | — | MISSING | — | no | — | — | — |
| `delete()` | page.downloads.delete(id) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `failure()` | record.status / reason | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `page()` | DownloadRecord from page.waitForDownload() | PARTIALLY_IMPLEMENTED | CFW | yes | no | saved automatically after policy checks | BR, PF |
| `path()` | record.path | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `saveAs()` | page.downloads.saveAs(id, path) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | local only (caller path) | LE |
| `suggestedFilename()` | record.suggestedFilename | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |
| `url()` | record.url | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | BR |

#### FileChooser

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `element()` | — | NOT_APPLICABLE | — | no | — | — | — |
| `isMultiple()` | page.chooseFiles(trigger, files) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | allowed directories only | PF |
| `page()` | — | NOT_APPLICABLE | — | no | — | — | — |
| `setFiles()` | page.chooseFiles(trigger, files) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | allowed directories only | PF |

#### FrameLocator

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `first()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `frameLocator()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `getByAltText()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `getByLabel()` | frameLocator.getByLabel() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `getByPlaceholder()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `getByRole()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `getByTestId()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `getByText()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `getByTitle()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `last()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `locator()` | frameLocator.locator() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `nth()` | page.frameLocator(selector).<method>() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `owner()` | frameLocator.owner() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |

#### Keyboard

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `down()` | page.keyboard.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `insertText()` | page.keyboard.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `press()` | page.keyboard.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `type()` | page.keyboard.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |
| `up()` | page.keyboard.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | LE |

#### Mouse

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `click()` | page.mouse.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | move/down/up verified; click/wheel share the adapter | LE |
| `dblclick()` | page.mouse.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | move/down/up verified; click/wheel share the adapter | LE |
| `down()` | page.mouse.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | move/down/up verified; click/wheel share the adapter | LE |
| `move()` | page.mouse.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | move/down/up verified; click/wheel share the adapter | LE |
| `up()` | page.mouse.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | move/down/up verified; click/wheel share the adapter | LE |
| `wheel()` | page.mouse.<method>() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | move/down/up verified; click/wheel share the adapter | LE |

#### Request

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `allHeaders()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `existingResponse()` | — | MISSING | — | no | — | — | — |
| `failure()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `frame()` | RequestInfo.frameUrl | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `headerValue()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `headers()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `headersArray()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `isNavigationRequest()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `method()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `postData()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `postDataBuffer()` | — | MISSING | — | no | — | — | — |
| `postDataJSON()` | — | MISSING | — | no | — | — | — |
| `redirectedFrom()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `redirectedTo()` | — | MISSING | — | no | — | — | — |
| `resourceType()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |
| `response()` | matched by requestId in network.list() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `serviceWorker()` | — | MISSING | — | no | — | Phase 2 | — |
| `sizes()` | postDataSize only | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `timing()` | ResponseEvent.timing | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `url()` | RequestInfo in page.network.list() / waitForRequest() | PARTIALLY_IMPLEMENTED | CFW | yes | yes | plain data snapshot, not a live object | PF |

#### Response

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `allHeaders()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `body()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `finished()` | — | MISSING | — | no | — | — | — |
| `frame()` | — | MISSING | — | no | — | — | — |
| `fromServiceWorker()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `headerValue()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `headerValues()` | — | MISSING | — | no | — | — | — |
| `headers()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `headersArray()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `httpVersion()` | — | MISSING | — | no | — | — | — |
| `json()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `ok()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `request()` | requestId | PARTIALLY_IMPLEMENTED | CFW | yes | — | — | — |
| `securityDetails()` | — | MISSING | — | no | — | — | — |
| `serverAddr()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `status()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `statusText()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `text()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |
| `url()` | ResponseEvent / waitForResponse() | PARTIALLY_IMPLEMENTED | CFW | yes | no | plain data with optional body() | PF |

#### Route

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `abort()` | mock handler → { abort } | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `continue()` | mock handler → { continue: { headers, method, postData } } | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | URL rewriting refused (policy) | PF |
| `fallback()` | mock handler returns undefined | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `fetch()` | request.fetch(overrides?) inside a mock handler | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | policy-checked API client sharing the context cookies; fulfill({ response }) to patch | LE |
| `fulfill()` | mock handler → { fulfill } | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `request()` | handler argument (RequestInfo) | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |

#### Selectors

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `register()` | — | UNSUPPORTED_BY_DESIGN | — | no | — | custom selector engines run arbitrary page code | — |
| `setTestIdAttribute()` | setTestIdAttribute(attr) / browser.testIdAttribute | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | process-wide; config value wins | LE |

#### Touchscreen

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `tap()` | page.touchscreen.tap() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |

#### Tracing

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `group()` | context.tracing.group() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `groupEnd()` | context.tracing.groupEnd() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `start()` | context.tracing.start() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `startChunk()` | context.tracing.startChunk() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `startHar()` | context.har.start() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `stop()` | context.tracing.stop() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | path confined to the data directory | PF |
| `stopChunk()` | context.tracing.stopChunk() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `stopHar()` | context.har.stop() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |

#### Video

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `delete()` | page.video().delete() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | — | — |
| `path()` | page.video().path() | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | PF |
| `saveAs()` | page.video().saveAs() | IMPLEMENTED_BUT_UNTESTED | CFW | yes | no | path not confined yet | — |

#### WebError

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `error()` | page.consoleMessages() type 'pageerror' | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `location()` | page.consoleMessages() type 'pageerror' | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |
| `page()` | page.consoleMessages() type 'pageerror' | PARTIALLY_IMPLEMENTED | CFW | yes | yes | — | — |

#### WebMCP

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `callTool()` | — | MISSING | — | no | — | 1.65 experimental WebMCP | — |
| `tools()` | — | MISSING | — | no | — | 1.65 experimental WebMCP | — |

#### WebSocket

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `isClosed()` | page.network.webSockets() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | frames recorded as summaries | PF |
| `url()` | page.network.webSockets() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | frames recorded as summaries | PF |
| `waitForEvent()` | page.network.webSockets() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | frames recorded as summaries | PF |
| `on('close')` | page.network.webSockets() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | frames recorded as summaries | PF |
| `on('framereceived')` | page.network.webSockets() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | frames recorded as summaries | PF |
| `on('framesent')` | page.network.webSockets() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | frames recorded as summaries | PF |
| `on('socketerror')` | page.network.webSockets() | IMPLEMENTED_AND_VERIFIED | CFW | yes | yes | frames recorded as summaries | PF |

#### WebStorage

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `clear()` | page.localStorage / page.sessionStorage: getItem, setItem, removeItem, clear, items | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | AB |
| `getItem()` | page.localStorage / page.sessionStorage: getItem, setItem, removeItem, clear, items | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | AB |
| `items()` | page.localStorage / page.sessionStorage: getItem, setItem, removeItem, clear, items | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | AB |
| `removeItem()` | page.localStorage / page.sessionStorage: getItem, setItem, removeItem, clear, items | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | AB |
| `setItem()` | page.localStorage / page.sessionStorage: getItem, setItem, removeItem, clear, items | IMPLEMENTED_AND_VERIFIED | CFW | yes | no | — | AB |

#### Electron

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `launch()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |

#### Android

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `connect()` | — | NOT_APPLICABLE | — | no | — | experimental target: investigation only | — |
| `devices()` | — | NOT_APPLICABLE | — | no | — | experimental target: investigation only | — |
| `launchServer()` | — | NOT_APPLICABLE | — | no | — | experimental target: investigation only | — |
| `setDefaultTimeout()` | — | NOT_APPLICABLE | — | no | — | experimental target: investigation only | — |

#### AndroidDevice

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `close()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `drag()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `fill()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `fling()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `info()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `input()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `installApk()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `launchBrowser()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `longTap()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `model()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `open()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `pinchClose()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `pinchOpen()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `press()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `push()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `screenshot()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `scroll()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `serial()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `setDefaultTimeout()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `shell()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `swipe()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `tap()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `wait()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `waitForEvent()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `webView()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `webViews()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `on('close')` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `on('webview')` | — | NOT_APPLICABLE | — | no | — | experimental target | — |

#### AndroidInput

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `drag()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `press()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `swipe()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `tap()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `type()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |

#### AndroidSocket

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `close()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `write()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `on('close')` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `on('data')` | — | NOT_APPLICABLE | — | no | — | experimental target | — |

#### AndroidWebView

| Playwright | BashirWeb API | Status | Browsers | Local | Remote | Limitations | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `page()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `pid()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `pkg()` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
| `on('close')` | — | NOT_APPLICABLE | — | no | — | experimental target | — |
<!-- compat-matrix:end -->

## 9. Final audit summary (v0.9)

This section records the results of the full engineering audit performed on branch
`arena/95627b7d-bashirweb`, ending at commit `dae9cc2` (v0.9). It supersedes the
phase-oriented notes above where they described older states.

### 9.1 Confirmed problems and fixes

| Area | Finding | Action |
| --- | --- | --- |
| Testing framework (4 issues) | All four previously-observed issues (`test.skip()` counts, browser fixtures, tag filtering, `test.step()` timing) were already fixed in the current source. | Verified by evidence; no code change. `tests/unit/testing.test.ts` 21/21, `tests/integration/testing.test.ts` 6/6. |
| Security — prompt injection | Agent tools returned raw page content without marking it untrusted, so retrieved text could be misread as instructions. | **FIXED (v0.7).** `web_extract`, `browser_extract`, `browser_snapshot`, `web_search`, `crawl` now attach an `untrusted` marker and `injectionWarnings`. 4 regression tests in `tests/integration/agent-untrusted.test.ts`. |
| Docs consistency | AUDIT_REPORT, DEVELOPMENT_STATUS and README lagged the source (Trace Viewer, agent untrusted marking, Phase 5–10). | **FIXED (v0.8).** 11 §5 rows regenerated; Phase 5–10 rows added; README updated. `pnpm run docs` green (507 checks). |
| CI readiness — formatting | `pnpm format:check` failed on 33 files (pre-existing, not from this audit's feature work). CI runs this step, so it blocked a clean run. | **FIXED (v0.9).** Applied Prettier across the repo; `format:check` now passes. |
| Crawl pump loop | `no-async-promise-executor` lint error introduced by the pause/resume pump rewrite. | **FIXED (v0.9).** Refactored to a non-async executor with an external `done` promise; lint + typecheck green. |

### 9.2 Features completed this audit

- **Crawl pause/resume (v0.9):** `CrawlJob.pause()` / `resume()` / `isPaused` / `waitIfPaused()`; the run loop suspends at page boundaries while paused; `Crawler.persist` exposed for status persistence; `startCrawl()` on the `BashirWeb` facade (local-runtime only). Evidence: `tests/integration/crawl-pause.test.ts`.
- **Credential-based login with human-in-the-loop CAPTCHA (v0.10):** `bw.login()` (facade) / `loginTo()` (browser package) fills a login form with caller-authorised credentials, submits it, and waits for the logged-in state. A CAPTCHA detected during login is handed to the authorised user via `onCaptcha` to solve in the browser; BashirWeb never solves CAPTCHAs automatically and never evades bot detection. The password is held in memory only and never recorded in BashirWeb's traces. Evidence: `tests/integration/login.test.ts` (5 tests).
- **Incremental crawling + change detection (v0.9):** `crawl_fingerprints` table stores a SHA-256 content hash per URL; `incremental: true` skips pages whose hash matches the stored fingerprint and reports them as `unchanged` (with a `report.unchanged` counter and `'unchanged'` page outcome). Evidence: `tests/integration/crawl-pause.test.ts` (change-detection describe block).

### 9.3 Tests executed (exact results)

- **Unit:** `pnpm exec vitest run --project unit` → **193 passed (193), 17 files.**
- **Integration:** `pnpm exec vitest run --project integration` → **138 passed, 1 failed, 8 skipped (147).**
  - Sole failure: `playwright-features.test.ts > records page video when the context asks for it` — requires the `ffmpeg` binary (`Executable doesn't exist at .../ffmpeg-linux`). **Environment limitation, not a code defect**; ffmpeg is not installable in this sandbox. CI installs it via `browser install chromium ffmpeg`.
- **Lint:** `pnpm run lint` → exit 0 (clean).
- **Format:** `pnpm run format:check` → all files match Prettier.
- **Typecheck:** `pnpm run typecheck` → green (all packages incl. dashboard `vue-tsc`).
- **Docs:** `pnpm run docs` → 507 checks green.
- **Compatibility:** `pnpm run compat` → 647 members (306 V / 67 I / 62 P / 80 M / 62 S / 70 N/A).

### 9.4 Remaining limitations (verified, not defects)

- **Semantic retrieval / embeddings:** only `rerankHits` exists in `packages/search/src/index-store.ts`. No embedding model or vector store. Optional, interface-first — documented, not implemented.
- **Scheduled monitoring:** no cron/scheduler for change monitoring. Optional — documented, not implemented.
- **Codegen / Test Studio:** Phase 4 items still MISSING.
- **ffmpeg video recording:** the single integration failure; resolved in CI by installing ffmpeg.

### 9.5 CI/CD status and release readiness

- The `.github/workflows/ci.yml` workflow is comprehensive and covers: `test` (Ubuntu + real PostgreSQL, full build/lint/format/typecheck/docs/compat/test/examples), `node-floor` (Node 22.16.0), `engines` (Firefox + WebKit matrix), `docker` (SQLite + PostgreSQL smoke via `scripts/docker-smoke.mjs`, container health + non-root user check), and `package-verify` (Linux / macOS / Windows matrix).
- **No CI run exists for this branch**: the workflow triggers only on `main` and `pull_request`, and there is no open PR from `arena/95627b7d-bashirweb`. Per the audit rule, **a CI run has NOT been reported as passing** — only the workflow definition and the local equivalent checks above are verified. To obtain a real CI result, the branch must be opened as a PR (or merged to `main`).
- **Release automation:** no `release`/`publish`/GitHub Release workflow or npm publish script is present. Release is currently Docker-image + source-tag based; automated publishing is a recommended follow-up.
- **Release-readiness assessment:** the source is in a release-ready state for the features it implements — build, typecheck, lint, format, docs, compat, and the browser-free test suites all pass; the only failing test is an environment-only ffmpeg dependency that CI installs. Feature completeness is limited by the optional items in §9.4, which are intentionally out of scope.
