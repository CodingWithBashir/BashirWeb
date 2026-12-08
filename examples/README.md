# Examples

Twelve runnable examples. Each one starts the bundled offline demo site (`examples/_shared.ts`, which serves `tests/fixtures/site` on 127.0.0.1), uses a temporary data directory, and cleans up after itself. None of them touch the public internet or need API keys.

The examples are ordered from the most basic browser operation up to the full hosted-server and agent/MCP surface, so you can read them top to bottom as a guided tour of BashirWeb's capabilities. Every example is a standalone TypeScript script you can run directly, typecheck with `pnpm typecheck`, and use as a starting point for your own automation.

## In this guide

- [Prerequisites](#prerequisites)
- [Running the examples](#running-the-examples)
- [Shared infrastructure](#shared-infrastructure)
- [The examples](#the-examples)
- [Common patterns across the examples](#common-patterns-across-the-examples)
- [Adding your own example](#adding-your-own-example)
- [What BashirWeb will not do](#what-bashirweb-will-not-do)
- [Verification](#verification)

## Prerequisites

Before running any example, make sure your environment satisfies the following.

1. **Node.js 22.16+ (22.x) or 24+.** The search index uses Node's built-in `node:sqlite` with FTS5, which is first bundled in those versions. Check with `node --version` and `node -e "require('node:sqlite')"`.
2. **Dependencies installed.** Run `pnpm install` from the repository root, then `pnpm build` so the packages are compiled to `dist/`.
3. **A Chromium browser.** Run `npx bashirweb browser install chromium` to download the Chromium matching the bundled Playwright version. On Linux, add `--with-deps` to also install the required system libraries. Alternatively, set `BASHIRWEB_CHROMIUM_PATH` to an existing Chromium binary on your machine.
4. **No API keys.** None of the examples need an API key, a cloud account, or internet access. The optional SearXNG example (05) uses a SearXNG-compatible endpoint served by the demo site itself unless you point `BASHIRWEB_SEARXNG_URL` at your own instance.

In a development environment without a system Chromium (for example a sandbox or CI container), `pnpm setup:chromium-fallback` extracts a portable build into `.cache/chromium/`, and the examples and tests pick it up automatically.

## Running the examples

```bash
pnpm install && pnpm build
pnpm examples              # run all 12 and report pass/fail
pnpm examples 07           # run the ones whose file name contains "07"
npx tsx --tsconfig tsconfig.tests.json examples/02-smart-interaction.ts   # run one directly
```

**Running all examples.** `pnpm examples` starts the demo site, runs every example in order, and reports pass/fail for each. It is the fastest way to confirm your environment is healthy end to end.

**Running a subset.** `pnpm examples 07` runs every example whose file name contains `07`. This is useful when you are iterating on one example and do not want to run the whole suite.

**Running a single example directly.** `npx tsx --tsconfig tsconfig.tests.json examples/02-smart-interaction.ts` runs one script on its own, which is the quickest way to debug a specific example with a real terminal and stack trace.

**Expected output.** Each example prints what it is doing and the assertions it checks. A passing example exits cleanly; a failing one reports the failing assertion. Because the examples use a temporary data directory and the offline demo site, re-running them is always deterministic — no external state to clean up between runs.

## Shared infrastructure

All examples share `examples/_shared.ts`, which:

- **Starts the offline demo site** on `127.0.0.1` by serving the fixture pages in `tests/fixtures/site`. This includes pages with forms, lists, ambiguous elements, SPA navigation, popups, iframes, shadow DOM and a SearXNG-compatible endpoint — so the examples are fully offline and deterministic.
- **Creates a temporary data directory** per run, so crawling, search indexes, workflows, sessions and agent tasks never pollute your real data directory. The directory is removed on cleanup.
- **Bootstraps a `BashirWeb` instance** against that temp directory and the local demo site, and **shuts it down** (closing the browser and flushing stores) when the example finishes, even if an error is thrown.

Because every example uses the same bootstrap, the scripts themselves focus on the feature being demonstrated. Copy `_shared.ts` into your own project to reuse the same offline-testing pattern.

## The examples

| #   | File                                                                     | Shows                                                                                                                         |
| --- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| 01  | [01-basic-browser.ts](01-basic-browser.ts)                               | Launch Chromium, navigate, read title and content, take a screenshot, close cleanly                                           |
| 02  | [02-smart-interaction.ts](02-smart-interaction.ts)                       | Target elements by role, label and text; `AmbiguousElementError` instead of guessing; disambiguating with `near` and `within` |
| 03  | [03-forms-and-approval.ts](03-forms-and-approval.ts)                     | Inspect forms, dry-run the field mapping, fill; consequential actions denied by default, then decided by an approval handler  |
| 04  | [04-crawl-and-search.ts](04-crawl-and-search.ts)                         | robots.txt- and sitemap-aware crawl into the SQLite FTS5 index, then local search with source labels                          |
| 05  | [05-hybrid-search-searxng.ts](05-hybrid-search-searxng.ts)               | Hybrid search merging the local index with a SearXNG source                                                                   |
| 06  | [06-content-extraction.ts](06-content-extraction.ts)                     | Metadata, headings, tables, links and JSON-LD as JSON, Markdown and text, from a rendered page and from raw HTML              |
| 07  | [07-visual-inspection.ts](07-visual-inspection.ts)                       | Screenshots, visible-element maps, layout inspection, annotation and pixel comparison, with no CV model                       |
| 08  | [08-workflow.ts](08-workflow.ts)                                         | Define, validate, save (versioned), run and export a JSON workflow                                                            |
| 09  | [09-workflow-cancel-resume.ts](09-workflow-cancel-resume.ts)             | Timeouts, cancellation and resuming from the last checkpoint                                                                  |
| 10  | [10-sessions.ts](10-sessions.ts)                                         | Isolated sessions with separate cookies and storage, save and restore                                                         |
| 11  | [11-hosted-server-and-remote-sdk.ts](11-hosted-server-and-remote-sdk.ts) | Start the HTTP API in-process and drive it with the same SDK in remote mode                                                   |
| 12  | [12-agent-tools-and-mcp.ts](12-agent-tools-and-mcp.ts)                   | Agent tools with structured results, and the same tools over MCP JSON-RPC                                                     |

### 01 — Basic browser

The entry point. It shows the minimal lifecycle: construct `BashirWeb`, `initialize()` it, open a page, read its title and content, take a screenshot, and `shutdown()` to close the browser cleanly. If you have never used BashirWeb before, start here — every later example assumes this lifecycle.

### 02 — Smart interaction

The core of BashirWeb's safety model. Demonstrates targeting elements by **role, label and text**, and — crucially — that ambiguity raises `AmbiguousElementError` instead of guessing. It then shows how to disambiguate explicitly with `near` (match relative to another element) and `within` (match inside a container). This is the pattern you should use whenever more than one element could plausibly match a description.

### 03 — Forms and approval

Shows `inspectForm` and `fillForm`: map form fields by label and fill them the way a human would. It then demonstrates the **consequential-action approval gate** — a destructive action is denied by default, and is only performed after an explicit approval handler approves it. Use this as the template for any form-filling flow that touches account settings, purchases or deletions.

### 04 — Crawl and search

A full retrieval pipeline. Crawls the demo site (respecting `robots.txt` and sitemaps, capped by depth and page count) into the local **SQLite FTS5** index, then runs a local search and prints each result with its **source label**. This is the offline, no-API-key path to "search a site".

### 05 — Hybrid search (SearXNG)

Extends 04 with **hybrid retrieval**: the local index is fused with a **SearXNG** source. By default it uses a SearXNG-compatible endpoint on the demo site, so it runs offline; set `BASHIRWEB_SEARXNG_URL` to point at your own SearXNG instance to search the live web. See [search.md](../docs/search.md#searxng-optional-keyless).

### 06 — Content extraction

Demonstrates the extraction layer: from both a **rendered page** and **raw HTML**, pull metadata, headings, tables, links and JSON-LD, and emit them as **JSON, Markdown and text**. This is how crawled pages become structured documents and how agent tools return page content.

### 07 — Visual inspection

The deterministic visual toolkit: **screenshots**, **visible-element maps** with bounding boxes, **layout inspection**, **annotation** and **pixel comparison** — all without a computer-vision model. Use this for visual regression checks and for producing a structured view of a page.

### 08 — Workflow

Defines a **JSON workflow**, validates it, saves it (versioned), runs it, and exports it. Workflows are the right choice when an automation is a fixed, reviewable sequence of steps that you want to version and re-run.

### 09 — Workflow cancel and resume

Extends 08 with the resilience features: **timeouts**, **cancellation**, and **resuming from the last checkpoint**. If a run is interrupted, you resume from where it stopped rather than starting over — the same durability model the agent engine applies to tasks.

### 10 — Sessions

Shows **session isolation**: separate cookies and storage per session, with **save and restore**. Use this when you need to preserve login state or storage across runs without exposing one session's data to another.

### 11 — Hosted server and remote SDK

Starts the **HTTP API in-process** and then drives it with the **same SDK in remote mode** (`runtime: 'remote'`). This proves the local and remote APIs are the same surface — only the construction differs. Use it as the template for multi-user or shared deployments. See [server.md](../docs/server.md).

### 12 — Agent tools and MCP

Demonstrates the **agent tools** with structured results (`AgentResult`: `ok`, `data`, `error`, `meta`), and then exposes the same tools over **MCP JSON-RPC**. This is how you plug BashirWeb into an external agent client, and the starting point for building agent loops. See [agents.md](../docs/agents.md).

## Common patterns across the examples

Several patterns recur across the examples. Recognising them will help you read any example quickly and reuse them in your own automation.

**The try/finally lifecycle.** Every example that opens a browser wraps its work in `try { ... } finally { await bw.shutdown(); }`. This guarantees the browser process is closed and stores are flushed even if an assertion throws. Adopt this pattern in your own scripts — a leaked browser process is the most common reason a long-running automation stalls.

**Deterministic targeting.** Whenever an example needs to interact with an element, it uses `page.smart.*` with a human description, and handles `AmbiguousElementError` by disambiguating with `near` or `within` rather than letting BashirWeb guess. This is the safety contract: describe intent, narrow when ambiguous, never rely on a silent pick.

**Temp-data isolation.** Every example operates on a temporary data directory created by the shared bootstrap. This means your real search index, workflows and sessions are untouched. When you write your own automation, decide deliberately whether to use a temp directory (for experiments and tests) or your real `dataDir` (for persistent, production work).

**Offline-first retrieval.** The crawl-and-search examples crawl the local demo site into the local SQLite index before searching. This is the offline pattern: crawl once, then query the local index with no network and no API key. The hybrid example extends it by fusing the local index with a SearXNG source.

**Structured results.** The agent examples branch on the structured `AgentResult` (`ok`, `data`, `error`) rather than catching throws. Tools return results, not exceptions, for tool-level failures — so agent loops branch on outcomes and the engine records them in the audit log.

**The same API, local and remote.** Example 11 is the proof that the local and remote SDKs are the same surface. When you write automation, write it against the `BashirWeb` API without caring which runtime is behind it; switch deployment by changing one option.

## Adding your own example

1. Create `examples/13-your-name.ts`.
2. Import the bootstrap from `_shared.ts` to get a `BashirWeb` instance bound to the offline demo site and a temp data directory.
3. Write the script using the public API; keep it focused on one feature.
4. Typecheck it (`pnpm typecheck`) and run it (`npx tsx --tsconfig tsconfig.tests.json examples/13-your-name.ts`).
5. Add a row to the table above.

## What BashirWeb will not do

BashirWeb does not bypass CAPTCHAs, paywalls, logins or other access controls in its core library, and it ships no stealth or anti-detection features. **Note:** Agent 1 (Chrome Extension Bridge) can auto-attempt to solve CAPTCHAs (reCAPTCHA, hCaptcha, Turnstile, Cloudflare) as an interactive feature — this is an opt-in browser automation capability, not a core library bypass. Crawling respects robots.txt and rate limits by default. Consequential actions (purchases, deletions, payments, publishing, sending messages, account changes) are denied unless you configure an approval mechanism, and they are never retried automatically. Model output (when AI is enabled) is treated as untrusted text and never used to bypass these safeguards.

The examples here follow the same rules: they crawl the bundled offline demo site, respect its robots.txt, and never attempt to bypass access controls.

## Verification

The examples are typechecked by `pnpm typecheck`, and `pnpm examples` runs them all and reports pass/fail. Both are part of the release checks, so an example that breaks the build is caught before release.
