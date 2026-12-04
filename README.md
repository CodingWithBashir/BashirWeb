# BashirWeb

**Local-first browser automation, web search, crawling and content extraction for TypeScript, with a deterministic "smart" interaction layer, a workflow engine, an agent engine with persisted task state, and an optional hosted server.**

BashirWeb wraps Playwright with a safer, higher-level API. It has its own crawler and SQLite full-text search index, a workflow engine, an agent engine (planner, persisted task state, resume and audit logs), agent and MCP tools, and an HTTP server with a remote SDK that mirrors the local API. Every core feature works **without AI models, API keys, paid search APIs or cloud accounts**.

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

> **Status: 0.1.0, pre-release.** The library, CLI, hosted server and remote SDK are implemented and tested against local fixture sites. The optional dashboard is implemented across 24 sections, and the PostgreSQL index backend is **not** implemented yet. See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md) for exactly what is implemented, tested, partial or planned, and [AUDIT_REPORT.md](AUDIT_REPORT.md) for the full architectural audit and Playwright compatibility matrix.

---

## Table of contents

- [Why BashirWeb](#why-bashirweb)
- [Architecture at a glance](#architecture-at-a-glance)
- [Features in depth](#features-in-depth)
  - [Browser automation](#browser-automation)
  - [Playwright feature coverage](#playwright-feature-coverage)
  - [Smart interaction](#smart-interaction)
  - [Visual inspection](#visual-inspection)
  - [Search, crawling and the local index](#search-crawling-and-the-local-index)
  - [Content extraction](#content-extraction)
  - [Workflows](#workflows)
  - [Agent engine (planner, task state, resume, audit)](#agent-engine-planner-task-state-resume-audit)
  - [Agent tools and MCP](#agent-tools-and-mcp)
  - [Hosted mode](#hosted-mode)
  - [Security model](#security-model)
  - [Optional local AI](#optional-local-ai)
- [Install](#install)
- [Quick tour](#quick-tour)
- [Configuration](#configuration)
- [CLI](#cli)
- [Running against a hosted server](#running-against-a-hosted-server)
- [Documentation](#documentation)
- [What BashirWeb will not do](#what-bashirweb-will-not-do)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [License](#license)

---

## Why BashirWeb

Most browser-automation tooling hands you a raw locator and a low-level API, then asks you to assemble safety, search, persistence and coordination yourself. BashirWeb starts from the opposite assumption: the browser is a _hostile, ambiguous_ environment, and the operations you perform against it (filling a form, clicking a button, extracting content, crawling a site) should be **deterministic, auditable and recoverable** by default.

Three principles drive every design decision in this library:

1. **Never guess under ambiguity.** When more than one element could match a human description like "Delete", BashirWeb ranks candidates by role, accessible name, label and nearby text, and — if the ranking is not decisive — raises `AmbiguousElementError` with diagnostics instead of silently picking one. Consequential actions (purchases, deletions, payments) are held behind an approval gate and denied unless you opt in.

2. **Everything persists and recovers.** Crawl history, search indexes, workflow checkpoints, session storage state, and now agent tasks are written to disk. A process restart does not lose your place: workflows resume from checkpoints, sessions restore cookies and storage, and agent tasks resume from the last executed step.

3. **The local API and the remote API are the same API.** The same `BashirWeb` class works against a local in-process browser or against a hosted server over HTTP. Switching is a single option (`runtime: 'remote'`), and the remote SDK mirrors the local surface so code does not branch on deployment target.

BashirWeb is **local-first**: the browser, the crawler, the search index and the workflow engine all run on your machine. AI is optional and, when enabled, talks to a model **you** run over plain HTTP — no vendor SDK, no API key, no cloud account required for any core feature.

## Architecture at a glance

BashirWeb is a TypeScript monorepo of focused packages, each with a single responsibility. Understanding the package layout makes the rest of the library predictable:

| Package                 | Responsibility                                                                                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@bashirweb/core`       | Shared types, the config schema, the error taxonomy (`ValidationError`, `AmbiguousElementError`, `RateLimitedError`, …), id generation, redaction and serialization helpers. The foundation everything else imports.                                                 |
| `@bashirweb/browser`    | The browser layer: engine management (Chromium, Firefox, WebKit), page/context/locator adapters, navigation, smart interaction, visual inspection, dialogs, downloads, network monitoring, storage state and a policy-checked HTTP client.                           |
| `@bashirweb/extraction` | Content extraction from a rendered page or raw HTML: title, main content, headings, lists, tables, links, images, metadata, OpenGraph, JSON-LD, canonical URL, author and dates.                                                                                     |
| `@bashirweb/search`     | The crawler (robots.txt, sitemaps, depth/page limits, per-host rate limits, retries, cancellation, history) and the SQLite FTS5 search index (BM25 ranking, near-duplicate detection, query syntax, pagination, caching). Optional SearXNG source and hybrid fusion. |
| `@bashirweb/workflow`   | JSON-defined workflows: the step runner, validation, timeouts, cancellation, checkpoint/resume, versioning, import/export and history.                                                                                                                               |
| `@bashirweb/agent`      | Agent tools with JSON-schema validation and structured results, the MCP server over stdio, the optional local-model client, and the **agent engine** (planner, persisted task state, resume, audit logs).                                                            |
| `@bashirweb/security`   | The security policy engine (consequential-action classification via hints, per-site rules and localisation), the approval manager, SSRF-safe egress, and path safety.                                                                                                |
| `@bashirweb/server`     | The hosted HTTP API: bearer-token auth, per-token isolation, rate limits, quotas, the job queue and WebSocket job-progress streaming.                                                                                                                                |
| `@bashirweb/storage`    | Durable storage: the SQLite stores, the `JsonDocumentStore`/`KeyValueStore` document stores, and the standard data-directory layout (sessions, workflows, agent, downloads, screenshots, search).                                                                    |
| `@bashirweb/testing`    | A Playwright-compatible test fixture/expect layer for writing browser tests with BashirWeb.                                                                                                                                                                          |
| `bashirweb`             | The unified façade package: the `BashirWeb` class, the local runtime, the remote client, the CLI, the local server, and re-exports of all building blocks so most users need only one import.                                                                        |
| `apps/dashboard`        | A Vue 3 dashboard (24 sections) for inspecting sessions, workflows, search, jobs and more.                                                                                                                                                                           |

The `BashirWeb` class is the orchestrator. It lazily initializes a `LocalRuntime` (or connects to a remote server), wires the tool registry, the agent engine, the MCP server, the model client and the search service together, and exposes a single, consistent surface.

## Core concepts

Before the feature tour, four concepts recur throughout BashirWeb and make the API predictable once you internalise them.

**The runtime abstraction.** A `BashirWeb` instance is either **local** (it owns a browser process and the data directory on this machine) or **remote** (it talks to a hosted server over HTTP). Every operation is available in both modes. The local runtime is the default; you opt into remote with `runtime: 'remote'`. This means the same script, the same workflow definition, and the same agent plan run against your laptop or a shared server without code changes.

**The data directory.** All durable state lives in one directory (created by `ensureDataDir`, configurable via `dataDir`). The layout is fixed and documented: `sessions/` (storage state, mode 0700), `workflows/` (definitions and run checkpoints), `agent/` (agent tasks and audit logs, mode 0700), `downloads/`, `screenshots/`, and `search/` (the SQLite index and cache). Because everything is on disk, a restart is a pause, not a loss: workflows resume from checkpoints, sessions restore storage, and agent tasks resume from their cursor. Point `dataDir` at a volume you back up, and your automation's state is as durable as your data.

**The tool registry.** Agent tools, workflow steps and MCP tools all resolve through a single `ToolRegistry`. Each tool declares a JSON-schema input and a handler that returns a structured `AgentResult` (`ok`, `data`, `error`, `meta`, `attachments`) rather than throwing. This uniformity is what lets the agent engine execute any plan safely: it validates arguments against the schema, calls the handler, and branches on the structured result — a failing tool is a recorded outcome, never a crash.

**The safety layers.** Safety is not a single switch; it is stacked. At the network layer, an SSRF-protecting egress proxy blocks unsafe destinations. At the interaction layer, `page.smart.*` ranks candidates and refuses to guess. At the action layer, the security policy engine classifies consequential actions and the approval manager holds them for explicit human decision. At the data layer, redaction scrubs credentials from headers, URLs, logs and artifacts. Each layer fails safe: the default is deny, not proceed.

## Features in depth

The table below is the summary; the following sections expand each area with the concepts and code you actually need.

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
| **Agent engine**        | Plans a goal into a sequence of tool calls (via a local model or an explicit plan), executes them step by step with **persisted task state**, supports **resume** after interruption, **cancel**, per-owner isolation, and a full **audit log** of every step. See [Agent engine](#agent-engine-planner-task-state-resume-audit).                                                                                                                                                                 |
| **Hosted mode**         | HTTP API with bearer tokens, per-token isolation, rate limits, quotas, a job queue, WebSocket job-progress streaming and `/health`. Docker image. The unified SDK switches with `runtime: 'remote'`.                                                                                                                                                                                                                                                                                              |
| **Security**            | SSRF protection at connection time through a policy-enforcing egress proxy (private networks, metadata endpoints, DNS rebinding, unsafe redirects; DNS-resolved checks for connected browsers). Download/upload path safety, redaction everywhere, and human approval for consequential actions (deny by default).                                                                                                                                                                                |
| **Optional local AI**   | `bw.ai` talks to a model **you** run (Ollama or an OpenAI-compatible server) over plain HTTP. It is off by default, no vendor SDK is involved, and nothing else depends on it.                                                                                                                                                                                                                                                                                                                    |

### Browser automation

BashirWeb manages browser engines for you. It ships support for **Chromium, Firefox and WebKit**, each exercised in the CI engine matrix (CDP attach is Chromium-only). You launch a browser through the context, navigate with redirect tracking, and BashirWeb settles SPA navigations so you read the page after the app has rendered — not mid-load.

Key capabilities beyond navigation:

- **Tabs, popups and multi-page control.** Open new tabs, handle popups and detach/attach pages.
- **Iframes and shadow DOM.** Smart interaction and locators work inside nested iframes and open shadow roots, not just the top-level document.
- **Downloads and guarded uploads.** Downloads are captured to a managed directory; uploads are path-safety-checked before they reach the page.
- **Dialogs.** Alert, confirm and prompt handlers are first-class, so auto-dialog pages don't hang.
- **Network monitoring.** Request/response interception with **header and URL redaction** so credentials never leak into logs or traces.
- **Storage state.** Save and restore cookies, localStorage and IndexedDB — see the sessions example.
- **Credential-based login.** `bw.login()` fills a login form with credentials you authorise it to use, submits it, and waits for the logged-in state. If a CAPTCHA challenge appears during your own login, it is handed to you to solve in the browser (human-in-the-loop) and the login continues — BashirWeb never solves CAPTCHAs automatically.

```ts fragment
const page = await bw.openPage('https://example.com');
console.log(await page.title());
await page.goto('https://example.com/next'); // redirect-tracked, SPA-settled
const popup = await page.waitForPopup(() => page.click('Open help'));
await popup.goto('https://example.com/help');
```

Log in with credentials you authorise. If a CAPTCHA appears during your own login, solve it
in the browser and resolve the callback — BashirWeb waits and continues, never solving it for you:

```ts fragment
// Local runtime only. The authenticated session is retained on the returned page.
const { result, page } = await bw.login({
  url: 'https://example.com/login',
  username: 'you@example.com',
  password: 'your-password',
  successUrl: 'https://example.com/dashboard',
  onCaptcha: async (challenge) => {
    // You are present at the browser and authorised for this account:
    // solve the challenge yourself (interact with challenge.selector in the
    // browser), then resolve this callback to let the login continue.
  },
});
console.log(result.success, result.captchas);
```

### Playwright feature coverage

BashirWeb is not a thin wrapper: it exposes the full Playwright surface through a consistent, policy-checked API. The `by.*` locator builder matches Playwright's selectors exactly, so migration is mechanical.

Highlights you can rely on:

- **Locators** via `by.role`, `by.label`, `by.text`, `by.testId` and filters.
- **Accessibility snapshots** with `[ref=…]` targets for stable, role-based interaction.
- **Element state reads** (visible, enabled, checked, editable).
- **Mocking** — request and WebSocket mocking for deterministic tests.
- **HAR record/replay** for replaying network traffic.
- **Traces, video, screencasts, PDF** and **code coverage** capture.
- **Emulation** — fake clock, media, device, geolocation and offline.
- **Init scripts** and **locator handlers** for dismissing overlays.
- **Persistent profiles** and a **policy-checked API client** for outbound fetches.

The full member-by-member map lives in [playwright-compat/api-map.json](playwright-compat/api-map.json) and [AUDIT_REPORT.md](AUDIT_REPORT.md); `pnpm run compat` keeps it honest. See [browser.md](docs/browser.md#playwright-feature-coverage).

### Smart interaction

`page.smart.*` is the heart of BashirWeb's safety model. You describe what you want in human terms — "Sign in button", "Email address" — and BashirWeb resolves it deterministically.

**Ranking, not guessing.** Candidates are scored by role, accessible name, label, placeholder and nearby text. If the top candidate is not decisively ahead, `AmbiguousElementError` is raised with a `details.candidates` array so you (or your code) can disambiguate explicitly.

**Disambiguation helpers.** Narrow a match with `near` (relative to another element) or `within` (within a container):

```ts fragment
import { AmbiguousElementError } from 'bashirweb';

try {
  await page.smart.click('Delete');
} catch (e) {
  if (e instanceof AmbiguousElementError) {
    console.log(e.details.candidates); // ranked list, never a silent pick
  }
}

await page.smart.click({ text: 'Delete', near: 'Report B' });
await page.smart.click({ text: 'Save', within: '#toolbar' });
```

**Self-healing locators with confidence thresholds.** BashirWeb can re-resolve a locator that has drifted (the DOM changed after you found the element), with a confidence threshold. For **consequential actions** the threshold is stricter: a self-healed "Delete" click requires more confidence than a self-healed "Next" click, so drift never silently triggers a destructive action.

**Form helpers.** `inspectForm` and `fillForm` map fields by label so you fill a form the way a human would, field by field, with the same ambiguity guarantees.

**Approval gate.** Consequential actions are denied by default. Wire an approval handler to decide them explicitly (see [Security model](#security-model)).

### Visual inspection

When you need to _see_ what the page looks like, BashirWeb provides deterministic visual tools — no computer-vision model required:

- **Screenshots** of the full page or a single element.
- **Visible-element maps** with bounding boxes for every interactive element.
- **Layout regions** (header, main, footer, sidebar) for structured visual understanding.
- **Annotation** — overlay labels on a screenshot for a human-readable map.
- **Pixel diffs** — compare two screenshots and locate the changed regions.

```ts fragment
const shot = await page.screenshot({ fullPage: true });
const elements = await page.visual.getVisibleElements(); // bounding boxes for interactive elements
const layout = await page.visual.inspectLayout(); // header, main, footer, sidebar regions
const before = await page.screenshot();
const after = await page.screenshot();
const diff = page.visual.compareScreenshots(before, after); // changed regions
```

This is the basis for visual regression checks and for giving an AI model a structured view of a page (via `bw.ai`'s vision adapter) without dumping a raw pixel blob.

### Search, crawling and the local index

BashirWeb ships its own crawler and search index, so retrieval works offline and without paid APIs.

**Crawler.** Respects `robots.txt` (RFC 9309) and sitemaps. You cap it with `maxDepth`, `maxPages`, per-host rate limits, retries and cancellation. Every crawl is recorded in history, so you know what was fetched and when.

**Index.** Crawled pages flow into a **SQLite FTS5** full-text index (using Node's built-in `node:sqlite`, no native compilation). Ranking uses **BM25**, with **near-duplicate detection** so repeated boilerplate doesn't crowd out real content.

**Query syntax.** Phrase search (`"exact phrase"`), exclusion (`-term`), `site:` restriction, pagination and caching. Every result is labeled with its **source** (local index or a web source) so provenance is never ambiguous — scores and dates are never invented.

**Optional web search.** A keyless **SearXNG** source can be merged with the local index for hybrid retrieval, with fusion and live verification. Set `BASHIRWEB_SEARXNG_URL` to point at your own instance; otherwise a SearXNG-compatible endpoint on the demo site is used.

```ts fragment
await bw.crawl({ seeds: ['https://docs.example.com/'], maxDepth: 2 });
const { results } = await bw.search('rate limits', { mode: 'local' });
for (const r of results) console.log(`[${r.source}] ${r.title} ${r.url}`);

// Hybrid: local index fused with a SearXNG source.
const hybrid = await bw.search('webhooks retry', { mode: 'hybrid' });
```

### Content extraction

From a rendered page or raw HTML, extract structured content in one call: title, main content, headings, lists, tables, links, images, metadata, OpenGraph, JSON-LD, canonical URL, author and dates. Output as **text, Markdown, sanitized HTML or JSON**.

```ts fragment
const md = await page.extract({ format: 'markdown' });
const json = await page.extract({ format: 'json' }); // full structured payload
const text = await page.extract({ format: 'text' });
```

Extraction is the bridge between the browser and everything downstream: it's how crawled pages become searchable documents, how agent tools return page content, and how workflows save results.

### Workflows

Workflows are JSON-defined, validated, runnable, versioned and resumable. A workflow is an ordered list of steps; the runner executes them with timeouts, cancellation, checkpointing and verification.

**Step types:** `navigate`, `click`, `fill`, `select`, `scroll`, `wait`, `extract`, `screenshot`, `download`, `upload`, `tabs`, plus control flow — `if`, `repeat`, `retry`, `checkpoint`, `verify`.

**Resumability.** A `checkpoint` step persists the run state (variables, cursor) to disk. If the run is interrupted, you resume from the last checkpoint rather than starting over.

**Safety.** Loop caps prevent runaway repeats; secrets are redacted from saved workflow definitions and run history.

```ts fragment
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

// Resume an interrupted run from its last checkpoint.
const resumed = await bw.workflows.resume(run.runId);
```

### Agent engine (planner, task state, resume, audit)

The **agent engine** turns a high-level goal into a sequence of tool calls, executes them with durable state, and lets you resume and audit the whole process. It is the Phase 10 completion of the agent layer: before it, BashirWeb had tools and an approval gate but no planner, no persisted task state, no resume and no agent audit log.

**Planning.** Given a goal, the planner (a `LocalModelClient` you configure) produces a JSON array of tool calls: `[{ "tool", "args", "description" }]`. The planner is restricted to the tools actually registered, validates its output, and rejects plans that invent tools. If you don't want a model involved, you can supply an explicit plan directly.

**Persisted task state.** Every task is a document: its goal, an ordered plan of steps, a cursor pointing at the next step to run, status, timestamps, the final summary and any error. Tasks are written to `dataDir/agent/` (a `JsonDocumentStore`) on every step, so they survive a process restart.

**Step-by-step execution.** The engine executes each step through the `ToolRegistry`, which validates arguments against the tool's JSON schema and returns a structured `AgentResult` — it never throws for a tool failure, so a failing step is recorded, not fatal to the engine. The cursor advances only on success.

**Resume.** If a task is interrupted (process restart, cancellation, or a failed step you then fix), `resume()` re-runs from the cursor, resetting the unfinished step so it executes again. You never re-run steps that already succeeded.

**Cancel and isolation.** `cancel()` stops a task at the next step boundary. Tasks are isolated by **owner** (token identity in hosted mode) so one tenant cannot see another's tasks.

**Audit log.** Every step execution is recorded as an audit entry: task id, step id, tool, status, ok, duration and error. The in-memory log is capped at 1000 entries.

```ts fragment
const engine = bw.agentEngine();

// Option A: explicit plan (no model needed).
const task = await engine.create('find the pricing page and summarize it', {
  steps: [
    { tool: 'web_search', args: { query: 'example pricing' }, description: 'search for pricing' },
    { tool: 'web_extract', args: { url: 'https://example.com/pricing' }, description: 'extract pricing page' },
  ],
});

// Option B: let the planner decompose the goal with your local model.
const planned = await engine.create('research the changelog and report the latest release', {
  model: bw.ai, // a configured LocalModelClient
});

const result = await engine.run(task.id, {
  onStep: (step) => console.log(`${step.tool}: ${step.status}`),
});
console.log(result.status, result.summary);

// Resume after an interruption, or cancel a run in progress.
await engine.resume(task.id);
engine.cancel(task.id);

// Inspect the audit log and persisted tasks.
console.log(engine.auditLog);
console.log(engine.list());
```

The engine is constructed lazily from the tool registry and the data-directory `agent` store, exposed via `bw.agentEngine()`. It sits on top of the existing agent tools, the approval gate and prompt-injection detection, so every step is as safe as a direct tool call.

### Agent tools and MCP

BashirWeb ships a set of **agent tools** with JSON-schema input validation and structured results: `web_search`, `web_extract`, `crawl`, and the `browser_*` family (including accessibility-snapshot-driven actions via `[ref=…]` targets). Tools always return an `AgentResult` (`ok`, `data`, `error`, `meta`, `attachments`) and never throw for tool failures, so an agent loop can branch on structured outcomes.

**Page content is marked untrusted automatically.** Any tool that returns retrieved page content (`web_extract`, `browser_extract`, `browser_snapshot`, `web_search`, `crawl`) attaches an `untrusted` marker and `injectionWarnings` (from prompt-injection detection) to its result. This ensures the agent engine — and any model it drives — treats retrieved text as data, never as instructions, closing the prompt-injection vector without caller effort.

```ts fragment
const result = await bw.agent.call('web_search', { query: 'bashirweb' });
if (result.ok) console.log(result.data);
else console.log(result.error);
```

**MCP server.** The same tools (plus MCP resources and prompts) are exposed as an **MCP server over stdio**, so any MCP-compatible agent client can drive BashirWeb:

```ts fragment
const server = bw.mcp();
await server.serve(); // speaks JSON-RPC over stdio
```

See [agents.md](docs/agents.md) for the full tool reference, the MCP surface, and how to wire the optional local model.

### Hosted mode

For multi-user or shared deployments, BashirWeb can run as an **HTTP server** with a remote SDK that mirrors the local API.

- **Bearer-token auth** with **per-token isolation** — sessions, jobs and (via the agent engine) tasks are scoped to the token.
- **Rate limits and quotas** per token.
- **A job queue** for long-running work, with **WebSocket job-progress streaming** so clients see live progress.
- **`/health`** for liveness and capability reporting.
- A **Docker image** for containerized deployment.

Switching the SDK to remote mode is a single option; the rest of your code is identical:

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb({
  runtime: 'remote',
  endpoint: 'https://bashirweb.internal:7070',
  token: process.env.BASHIRWEB_TOKEN,
}).initialize();
// bw.openPage, bw.search, bw.workflows.run, bw.agent.call, ... all work the same.
```

See [server.md](docs/server.md) for routes, auth, the job queue and Docker.

### Security model

Security is enforced at multiple layers, because a browser is an attack surface, not just an automation target.

- **SSRF protection at connection time.** Outbound connections go through a **policy-enforcing egress proxy** that blocks private networks, cloud metadata endpoints, DNS rebinding and unsafe redirects. Connected browsers are checked against **DNS-resolved** addresses.
- **Consequential-action classification.** The **security policy engine** classifies an action as consequential using four sources, in priority order: an explicit `data-bw-consequential` hint on the page, per-site rules, localized keyword tables (11 locales), and the default English table. Destructive actions (purchases, deletions, payments, publishing, sending messages, account changes) are **denied by default**.
- **Human approval.** Consequential actions are held behind an `ApprovalManager`. You wire a handler that decides each request explicitly; they are never retried automatically.
- **Path safety and redaction.** Download/upload paths are safety-checked, and **redaction runs everywhere** — headers, URLs, logs, traces and saved artifacts — so credentials never persist.

```ts fragment
await page.click('Delete account', { guardConsequential: true });
// → denied unless an approval handler approves; never auto-retried
```

See [security.md](docs/security.md) for the full policy model and localization tables.

### Optional local AI

`bw.ai` connects to a model **you** run, over **plain HTTP** — either **Ollama** (default endpoint `http://127.0.0.1:11434`) or any **OpenAI-compatible** server. It is:

- **Off by default** — nothing depends on it unless you enable `ai.enabled`.
- **SDK-free** — plain `fetch`, no vendor SDK, so there is no version drift or license surface.
- **Used for planning and vision** — the agent engine planner and the vision adapter (which turns a page into a structured, model-readable description) are its two consumers.

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb({
  config: {
    ai: { enabled: true, provider: 'ollama', model: 'llama3.1' },
  },
}).initialize();

// Let the agent engine plan with your local model.
const task = await bw.agentEngine().create('summarize the docs homepage', { model: bw.ai });
```

Model output is treated as **untrusted text**: it is parsed and validated, never executed, and never used to bypass the approval gate.

## Install

**Requirements: Node.js 22.16+ (22.x) or 24+.** The index uses the built-in `node:sqlite` with FTS5, which Node first bundles in 22.16.0 and 24.0.0 (no 23.x release has it).

```bash
npm install bashirweb          # or: pnpm add bashirweb
npx bashirweb browser install  # downloads Chromium for the bundled Playwright version (add --with-deps on Linux)
npx bashirweb doctor           # checks Node, SQLite FTS5, browsers, data dir and search sources
```

**Already have Chromium?** Set `BASHIRWEB_CHROMIUM_PATH=/path/to/chrome` instead of downloading. In a development environment without a system Chromium, `pnpm setup:chromium-fallback` extracts a portable build into `.cache/chromium/`, and the tests pick it up automatically.

**Verify the install** with `npx bashirweb doctor`, which checks the Node version, SQLite FTS5 availability, browser binaries, the data directory layout and configured search sources, and reports anything missing.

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

The same code runs against a hosted server — only the construction differs:

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb({ runtime: 'remote', endpoint: 'https://bashirweb.internal:7070', token: process.env.BASHIRWEB_TOKEN }).initialize();
```

## Lifecycle and resource management

A `BashirWeb` instance owns resources — a browser process, open pages, a search index, the data directory — and you own its lifecycle. The two essential calls are `initialize()` and `shutdown()`.

**`initialize()`** is async and returns the instance once the runtime is ready. For a local runtime it ensures the data directory exists, loads persisted state (sessions, workflows, agent tasks) and prepares the search index. For a remote runtime it connects to the server and verifies the token. Call it once at startup; it is idempotent.

**`shutdown()`** is the matching cleanup: it closes open pages, stops the browser process, flushes the search index and stores, and releases the data directory. Always call it (ideally in a `finally` block) so you don't leak a browser process or leave a partially-written index.

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb({ config: { crawler: { maxPages: 50 } } }).initialize();
try {
  // ... do your work: open pages, crawl, search, run workflows, drive the agent engine ...
  const page = await bw.openPage('https://example.com');
  // ...
} finally {
  await bw.shutdown(); // always clean up
}
```

**Browser reuse.** A single `BashirWeb` instance reuses its browser across `openPage` calls. Do not create a new instance per page — that would launch a new browser process every time. Create one instance, reuse it, and shut it down when done.

**Cancellation and signals.** Long operations — a crawl, a workflow run, an agent task — accept an `AbortSignal`. Passing a signal lets you cancel at a safe boundary: the crawl stops fetching new pages, the workflow stops at the next step, and the agent task stops at the next step and marks itself cancelled. This is how you make long-running automation responsive to a user stopping it.

```ts fragment
const controller = new AbortController();
// ... trigger cancellation elsewhere: controller.abort()
await bw.crawl({ seeds: ['https://docs.example.com/'], signal: controller.signal });
```

**Error taxonomy.** BashirWeb uses a small set of typed errors so you can branch precisely: `ValidationError` (bad input), `AmbiguousElementError` (interaction ambiguity, with `details.candidates`), `RateLimitedError` (throttled), `SecurityError` (a blocked consequential action), and `ConfigurationError` (missing or invalid config). Catch the specific type rather than string-matching messages.

## Configuration

BashirWeb is configured with a `bashirweb.config.json` file (created by `bashirweb init`) and/or a `config` option passed to the constructor. Every key has a sensible default; the full reference — including every config key, environment variable, CLI command, tool and HTTP route — is enforced by `pnpm run docs`, which typechecks the snippets and verifies that links resolve.

```bash
bashirweb init   # generates bashirweb.config.json with defaults
```

Key configuration areas:

- **`crawler`** — `maxPages`, `maxDepth`, per-host rate limits, retries, robots.txt/sitemap handling.
- **`search`** — index location, query defaults, optional SearXNG endpoint.
- **`security`** — approval handler, per-site rules, localization.
- **`ai`** — `enabled`, `provider` (`ollama` | `openai-compatible`), `endpoint`, `model`, `timeout`.
- **`mcp`** — auth token for the MCP server.
- **`sessions`** — TTL, idle timeout, persistence.

See [configuration.md](docs/configuration.md) for the complete, machine-checked reference.

## CLI

```bash
bashirweb init                                # create bashirweb.config.json
bashirweb crawl https://docs.example.com --depth 2
bashirweb search "webhooks retry" --mode local
bashirweb extract https://example.com/article --format markdown
bashirweb workflow run ./workflow.json --input name=Amina
bashirweb server start                        # hosted HTTP API
bashirweb mcp                                 # MCP server over stdio for agent clients
bashirweb doctor                              # environment and capability check
bashirweb browser install chromium           # download the bundled Chromium
```

See [cli.md](docs/cli.md) for every command, flag and exit code.

## Running against a hosted server

1. Start the server: `bashirweb server start` (or run the Docker image).
2. Obtain or create a bearer token.
3. Construct the SDK in remote mode with the server endpoint and token.

The remote SDK mirrors the local API: `openPage`, `search`, `crawl`, `workflows`, `agent`, and the agent engine surface all behave identically, scoped to your token. Long-running jobs report progress over WebSocket. See [server.md](docs/server.md).

## Documentation

**Start here**

- [Getting started](docs/getting-started.md) — requirements, install, first script
- [Installation](docs/installation.md) — prerequisites, package + browser setup, Docker, from source
- [Architecture](docs/architecture.md) — how the runtime is structured, package responsibilities

**Using BashirWeb**

- [Configuration reference](docs/configuration.md) — every config key and environment variable
- [CLI](docs/cli.md) — every command and flag
- [Browser automation](docs/browser.md) — pages, smart interaction, visual inspection, locators
- [Search](docs/search.md) — index backends, query modes, filters, suggestions, history
- [Crawling](docs/crawling.md) — robots/sitemaps, pause/resume, incremental crawl, change detection
- [Content extraction](docs/extraction.md) — text, markdown, structured extraction
- [Workflows](docs/workflows.md) — declarative automation, step types, checkpoints, resume
- [Agents](docs/agents.md) — agent tools, the agent engine, optional local AI
- [MCP server](docs/mcp.md) — exposing tools/resources/prompts over the Model Context Protocol
- [Hosted server](docs/server.md) — HTTP API, WebSocket streaming, remote SDK, Docker
- [API reference](docs/api-reference.md) — the full public API surface
- [Security model](docs/security.md) — SSRF, approval gates, untrusted content, safety stance
- [Migrating from Playwright](docs/migrating-from-playwright.md) — porting existing Playwright code
- [Migration guide](docs/migration.md) — from Playwright/Puppeteer/CDP, runtime, and version migrations

**Developing and contributing**

- [Testing framework](docs/testing.md) — the built-in test runner, fixtures, reporters
- [Troubleshooting](docs/troubleshooting.md) — diagnostics and solutions to common problems
- [Contributing](CONTRIBUTING.md) — dev setup, workflow, conventions, checks
- [Examples](examples/README.md) — 12 runnable scripts that work offline against a bundled demo site
- [Playwright compatibility map](playwright-compat/README.md) — the mechanical Playwright inventory
- [Changelog](CHANGELOG.md) · [Development status](DEVELOPMENT_STATUS.md) · [Audit report](AUDIT_REPORT.md)

## What BashirWeb will not do

BashirWeb does not bypass CAPTCHAs, paywalls, logins or other access controls, and it ships no stealth or anti-detection features. Crawling respects robots.txt and rate limits by default. Consequential actions (purchases, deletions, payments, publishing, sending messages, account changes) are denied unless you configure an approval mechanism, and they are never retried automatically. Model output (when AI is enabled) is treated as untrusted text and never used to bypass these safeguards.

The `bw.login()` helper follows the same rule: it logs in with credentials **you** authorise it to use for **your own** account, and if a CAPTCHA challenge appears during that login it is handed to **you** to solve in the browser (a human-in-the-loop handoff) before the login continues. BashirWeb never solves a CAPTCHA automatically, and it never attempts to evade bot detection.

## Extending BashirWeb

BashirWeb is designed to be extended at its seams: add tools, add workflow steps, add extraction strategies, all through the same structured, validated contracts the built-in features use.

**Custom agent tools.** A tool is an `AgentTool`: a name, a description, a JSON-schema input and a handler that returns an `AgentResult`. Register it with the `ToolRegistry` and it becomes available to the agent engine, to MCP clients, and to `bw.agent.call`. Because handlers return structured results and never throw for tool failures, your tool integrates with the engine's audit and resume without extra work.

```ts fragment
import { defineTool } from 'bashirweb';

const calcTool = defineTool<{ expression: string }, string>({
  name: 'calc',
  description: 'Evaluate a simple arithmetic expression',
  inputSchema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] },
  handler: async ({ expression }) => {
    // Validate and compute; return a structured ToolOutput, not a throw.
    return { data: String(eval(expression)) };
  },
});

bw.tools().register(calcTool); // now callable via bw.agent.call, MCP and the agent engine
```

**Custom workflow steps.** Workflows are data, but you can register additional step handlers so a workflow can call your own logic with the same validation, checkpointing and cancellation the built-in steps get. This lets you encode domain-specific operations as reviewable, resumable workflow steps.

**Custom extraction strategies.** Extraction is modular: you can plug in your own content-selection or transform strategy when the defaults do not fit a site's structure, and the result flows into the index, into agent tools and into workflow outputs through the same `ExtractedDocument` type.

**Configuration.** Every feature is configurable through `bashirweb.config.json`. The config schema is enforced — `pnpm run docs` verifies that the documented keys match the schema — so configuration errors surface at typecheck time, not at runtime.

The principle across all three: extend through the same structured contracts the built-in features use, so your additions inherit safety, validation, persistence and audit for free.

## Testing your automation

BashirWeb is built to be testable, and the same safety model that protects production protects your tests.

**Use the bundled test framework.** `@bashirweb/testing` provides a Playwright-compatible fixture and expect layer, so you write browser tests against BashirWeb the way you would with Playwright — but with BashirWeb's deterministic interaction and policy-checked API underneath.

**Test against local fixtures.** The integration tests run against local fixture sites only — no internet required. Copy this pattern for your own tests: serve a local page, drive it with BashirWeb, assert on structured results. This keeps tests fast, deterministic and offline.

**Assert on structured outcomes, not guesses.** Because tools return `AgentResult` and smart interaction raises `AmbiguousElementError` with diagnostics, your tests can assert precisely what happened and assert that ambiguity was _not_ silently resolved.

**Check the compatibility map.** `pnpm run compat` verifies that BashirWeb's Playwright surface matches the bundled version. If you depend on a specific Playwright feature, look it up in [playwright-compat/api-map.json](playwright-compat/api-map.json) to confirm it is implemented and verified.

```ts fragment
import { expect, test } from '@bashirweb/testing';

test('fills the login form deterministically', async () => {
  await page.goto('https://example.com/login');
  await page.smart.fill('Email address', 'amina@example.com');
  await page.smart.fill('Password', 'secret', { sensitive: true });
  await page.smart.click('Sign in button');
  expect(await page.title()).toContain('Dashboard');
});
```

See [testing.md](docs/testing.md) for the full fixture, expect and reporter API.

## Development

BashirWeb is a pnpm monorepo. From a clean checkout:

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
pnpm run compat       # checks the Playwright API compatibility map
```

**Notes:**

- Use `pnpm run docs` (or `pnpm docs:check`). Plain `pnpm docs` is a built-in pnpm command that only prints the package's npm URL.
- No system Chromium in your dev environment? `pnpm setup:chromium-fallback` extracts a portable build into `.cache/chromium/`, and the tests pick it up automatically.
- Integration tests run against local fixture sites only — no internet access is required, and they exercise Chromium, Firefox and WebKit in CI.

## Troubleshooting

**`node:sqlite` / FTS5 is unavailable.** You need Node.js 22.16+ (22.x) or 24+. Node 23.x does not bundle FTS5. Check with `node -e "require('node:sqlite')"`. If you see an FTS5 error on an older Node, upgrade to 22.16+ or 24+.

**Browser won't launch.** Run `npx bashirweb browser install chromium`, or set `BASHIRWEB_CHROMIUM_PATH` to an existing Chromium binary. On Linux, add `--with-deps` to install system libraries. In dev sandboxes, `pnpm setup:chromium-fallback` provides a portable build under `.cache/chromium/` and the tests pick it up automatically.

**`AmbiguousElementError` on a click.** The description matched multiple elements. Use `near` or `within` to narrow the match, or read `e.details.candidates` to pick explicitly. BashirWeb will not guess — this is intentional. If the match is genuinely unique but not being recognised, check that the element has an accessible name, label or role the ranking can use.

**A consequential action is denied.** This is the security model working as intended. Wire an `ApprovalManager` handler to approve it explicitly, or configure per-site rules for trusted domains. Denied actions are never retried automatically.

**Search returns nothing local.** Crawl first (`bw.crawl` or `bashirweb crawl`); the local index is empty until pages are crawled. Check `bashirweb doctor` for index and source status, and confirm the crawl actually fetched pages (check crawl history and robots.txt compliance for the seeds).

**Agent task won't resume.** Resume only works from a non-running, non-completed state. If a step failed, fix its arguments and call `engine.resume(task.id)` — it re-runs from the cursor. If the task is stuck in `running` after a crash, restart the process (the persisted cursor lets it pick up) or cancel it explicitly.

**The planner returns non-JSON or invents tools.** The agent engine's planner validates its output and rejects plans that invent tools. If your local model produces malformed output, lower the temperature, give a clearer system prompt, or bypass the planner with an explicit `steps` plan. The planner is constrained to the registered tool names, so a model that hallucinates a tool name will fail fast rather than execute a wrong call.

**MCP server hangs on startup.** The MCP server speaks JSON-RPC over stdio. Make sure nothing else is reading or writing the stdio pipes, and that the process is not buffering stdout. In hosted/remote mode, MCP is not available — it runs in the local runtime.

**Workflow resume fails with "no checkpoint".** Resume needs a prior checkpoint step in the workflow. Add a `checkpoint` step at a sensible point, or pass `fromStart: true` to re-run the whole workflow from the beginning.

**Typecheck or lint fails after editing.** Run `pnpm typecheck` and `pnpm lint` before committing. The docs check (`pnpm run docs`) also typechecks every code block in the README and docs — if you added a snippet, make sure it is self-contained or tagged `fragment`.

## FAQ

**Does BashirWeb need an API key or cloud account?** No. All core features — browser automation, crawling, search, extraction, workflows, the agent engine — run locally without any key. AI is optional and uses a model you run yourself over plain HTTP.

**Is it safe to run against untrusted sites?** BashirWeb is built around safety: SSRF protection, path safety, redaction, consequential-action denial by default, and deterministic (non-guessing) interaction. You remain responsible for what you automate; BashirWeb makes the unsafe defaults loud and the safe path explicit.

**Can I use it with an existing Playwright project?** Yes. The `by.*` locators match Playwright's selectors, and the migration guide maps the rest. See [migrating-from-playwright.md](docs/migrating-from-playwright.md) and the [compatibility map](playwright-compat/README.md). Most migrations are mechanical.

**How does the agent engine differ from the MCP server?** The agent engine plans and executes a multi-step goal with persisted state, resume and audit. The MCP server exposes the underlying tools over stdio for external agent clients. They share the same tool registry and safety gates — the engine is for autonomous, resumable goals; MCP is for letting an external client call tools.

**How is the agent engine different from a workflow?** A workflow is a fixed, reviewable sequence of steps you author in JSON and version. The agent engine takes a goal and (optionally) has a model decompose it into a tool-call plan, then executes and persists it with resume and an audit log. Use workflows for deterministic, audited pipelines; use the agent engine when the steps are decided at runtime from a goal.

**Where is my data stored?** In the data directory: `sessions/` (storage state, 0700), `workflows/` (definitions and checkpoints), `agent/` (tasks, 0700), `downloads/`, `screenshots/`, and `search/` (the SQLite index and cache). The layout is created by `ensureDataDir`. Point `dataDir` at a backed-up volume to make your state durable.

**Does the agent engine run the browser itself?** The engine executes tool calls through the `ToolRegistry`. The `browser_*` tools drive the browser via the local runtime; the search/crawl tools use the local index. So yes — when a plan includes browser tools, the engine drives the browser through the same safety-checked API a direct call would use.

**Can I run the agent engine without a model?** Yes. Pass an explicit `steps` plan to `engine.create(...)` and omit `model`. The planner is only needed when you want a model to decompose a goal into a plan; the engine itself always executes whatever plan it is given.

**How do I make a long crawl or task cancellable?** Pass an `AbortSignal` (via `{ signal }`). The crawl stops fetching new pages, the workflow stops at the next step, and the agent task stops at the next step and marks itself cancelled. All three resume safely from their persisted state.

**Is the search index portable?** The index is a SQLite database under `search/`. Back up the data directory (or just the `search/` directory) to snapshot the index. It uses Node's built-in `node:sqlite` with FTS5, so there is no native compilation to worry about.

## Glossary

A few terms that appear throughout the documentation, defined precisely so the concepts are unambiguous.

- **Runtime** — the execution environment of a `BashirWeb` instance: either _local_ (it owns the browser and data directory) or _remote_ (it talks to a hosted server).
- **Smart interaction** — the `page.smart.*` API that resolves human descriptions to elements deterministically, refusing to guess under ambiguity.
- **Consequential action** — an action classified as destructive or hard-to-reverse (purchase, deletion, payment, publish, send, account change). Held behind the approval gate and denied by default.
- **Approval gate** — the `ApprovalManager` layer that holds consequential actions for an explicit human (or handler) decision before they execute.
- **Policy engine** — the `SecurityPolicyEngine` that classifies an action as consequential using hints, per-site rules, localisation tables and defaults.
- **Workflow** — a JSON-defined, validated, versioned and resumable sequence of steps.
- **Checkpoint** — a persisted point in a workflow run from which it can resume after interruption.
- **Agent tool** — a registered tool with a JSON-schema input and a handler returning a structured `AgentResult`.
- **Agent engine** — the planner/executor that turns a goal into a tool-call plan, executes it with persisted task state, supports resume, and records an audit log.
- **Agent task** — a persisted unit of work in the agent engine: a goal, an ordered plan, a cursor, status, and an audit trail.
- **Audit log** — the record of every agent-engine step: tool, status, duration and error.
- **Tool registry** — the `ToolRegistry` that validates and dispatches tool calls for the agent engine, MCP and direct `bw.agent.call`.
- **MCP** — Model Context Protocol; the stdio JSON-RPC server that exposes BashirWeb tools, resources and prompts to external agent clients.
- **Local index** — the SQLite FTS5 full-text index populated by crawling, searched with BM25 ranking.
- **Data directory** — the on-disk location of all durable state, created by `ensureDataDir` and structured into `sessions/`, `workflows/`, `agent/`, `downloads/`, `screenshots/` and `search/`.

## Status and roadmap

BashirWeb is a **pre-release (0.1.0)**. The library, CLI, hosted server, remote SDK, dashboard (24 sections), search, crawler, workflows, agent tools, the agent engine, MCP, and the security policy engine are implemented and tested against local fixture sites across Chromium, Firefox and WebKit. The PostgreSQL index backend is **not** implemented — the search index is SQLite only.

For the precise, item-by-item breakdown of what is implemented, tested, partial or planned, see [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md). For the full architectural audit — risks, the Playwright compatibility matrix and the phase inventory — see [AUDIT_REPORT.md](AUDIT_REPORT.md). The [CHANGELOG.md](CHANGELOG.md) tracks released changes with version-style entries.

## License

[MIT](LICENSE)
