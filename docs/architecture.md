# Architecture

BashirWeb is a pnpm monorepo of ten ESM TypeScript packages. Most users install only `bashirweb`, which re-exports the others. The split keeps dependencies acyclic and lets the heavy parts (Playwright, the HTTP server) be skipped by consumers who only need extraction or search.

```text
                         ┌────────────────────────────── bashirweb ──────────────────────────────┐
                         │ BashirWeb (unified SDK) · LocalRuntime · RemoteClient · CLI · startServer │
                         │ BrowserWorkflowHost · createAgentTools · LocalServerBackend · page actions │
                         └──┬──────────┬──────────┬──────────┬──────────┬──────────┬──────────────┘
                            │          │          │          │          │          │
                        browser     search    workflow     agent      server    storage
                            │          │          │          │          │          │
                            ├──── extraction ─────┘          │          │          │
                            │          │                     │          │          │
                            └──────────┴────── security ─────┴──────────┴──────────┘
                                                  │
                                                core
```

| Package                 | Responsibility                                                                                                                                                                                                                                                                                  | Runtime deps           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `@bashirweb/core`       | Config schema, validation and env loading; typed errors with retry classification; typed event bus; logger with redaction; URL and text utilities (normalization, SimHash)                                                                                                                      | none                   |
| `@bashirweb/security`   | `NetworkPolicy` (IP classification, connection-time checks), `EgressProxy`, path safety, download and upload policy, `ApprovalManager` and action classification, untrusted-content helpers                                                                                                     | core                   |
| `@bashirweb/storage`    | `node:sqlite` helpers, JSON document and key-value stores, data directory layout with safe file modes                                                                                                                                                                                           | core, security         |
| `@bashirweb/extraction` | HTML → document (main content, metadata, OpenGraph, JSON-LD, tables, links), Markdown conversion, sanitized HTML                                                                                                                                                                                | core, cheerio          |
| `@bashirweb/browser`    | Adapter interfaces over Playwright (`BrowserAdapter`, `BrowserContextAdapter`, `PageAdapter`, `LocatorAdapter`, `DownloadAdapter`, `ScreenshotAdapter`), browser manager (launch and connect), sessions, `BashirPage`, navigation manager, network monitor, smart interaction, visual inspector | playwright-core, pngjs |
| `@bashirweb/search`     | Safe fetcher, robots.txt, sitemaps, crawler, SQLite FTS5 index, search service (modes, fusion, cache), source adapters                                                                                                                                                                          | cheerio                |
| `@bashirweb/workflow`   | Workflow types, validator and engine (control flow, retries, timeouts, checkpoints, history, versions). Browser-agnostic: talks to a `WorkflowHost`                                                                                                                                             | none (internal only)   |
| `@bashirweb/agent`      | Tool registry with JSON-Schema validation and structured results, MCP stdio server, optional local-model client (plain HTTP)                                                                                                                                                                    | none (internal only)   |
| `@bashirweb/server`     | HTTP server, routing, auth, rate limiting, job queue. Backend-agnostic: talks to a `ServerBackend`                                                                                                                                                                                              | none (internal only)   |
| `bashirweb`             | Wires everything together                                                                                                                                                                                                                                                                       | all of the above       |

## Key design decisions

**Interfaces at the seams.** The workflow engine knows nothing about browsers. It calls `WorkflowHost.execute(step)` and `evaluate(condition)`, which `BrowserWorkflowHost` implements, so it can be unit-tested with a fake host. Likewise, the HTTP server calls a `ServerBackend` (`LocalServerBackend` in `bashirweb`), and Playwright is only touched inside `browser/src/adapter/playwright.ts`.

**One page API, two transports.** `WebPage` is the interface shared by `BashirPage` (local) and `RemotePage` (HTTP). The server's page-action table (`PAGE_ACTIONS`) is the single list of remotely callable methods, and `RemotePage` maps one-to-one onto it.

**Deterministic smart interaction.** Targets are resolved by scanning the accessibility-relevant DOM (role, accessible name, label, placeholder, text, title, test ids) inside the page. Candidates are ranked with explainable weights (`reasons`), and ties within 0.04 raise `AmbiguousElementError`. Self-healing re-scans after DOM changes and accepts a replacement only above a confidence threshold, with a stricter threshold for consequential actions.

**Security below the API.** SSRF protection lives in the egress proxy and the fetcher's DNS lookup, not in individual methods, so new features inherit it. Approval checks live in the smart-interaction and workflow layers, at the point where an action is about to happen.

**Labeled provenance.** Search results carry `source`, `providers` and `engines`. Scores and dates come only from a provider or the page itself, and are `null` otherwise.

**No AI in the core.** ESLint forbids AI SDK imports in all packages. The optional local-model client uses `fetch` against Ollama or OpenAI-compatible endpoints, and nothing calls it unless the user does.

## Data directory

```text
.bashirweb/
├── search/index.db            SQLite: documents and the FTS5 index
├── search/meta.db             SQLite: crawl history and the search result cache
├── sessions/<id>.json         Saved session storage state (directory 0700, files 0600)
├── workflows/definitions/     <id>.json: workflow definitions with version history
├── workflows/runs/            <runId>.json: run records with logs, steps, checkpoints (0700 / 0600)
├── downloads/                 Browser downloads (sanitized names)
├── screenshots/               Screenshots saved by workflows
└── server.json                PID record for `bashirweb server stop`
```

## Events

`bw.events` is a typed event bus. The events are `browser:*`, `page:*`, `navigation:*`, `network:*`, `interaction:*`, `element:*`, `locator:*`, `download:*`, `session:*`, `crawler:*` and `workflow:*`. Payloads are redacted. See [browser](browser.md#events) for the list.

## Testing

- **Unit tests** (`tests/unit`): config and env, IP classification and network policy, paths and approvals, redaction, storage and extraction, robots, sitemaps, index and query parsing, workflow validation and engine with a fake host, tool registry, rate limiter and job queue, PNG diffing, and the local-model client against a stubbed `fetch`.
- **Integration tests** (`tests/integration`): a real Chromium against a local fixture site (`tests/fixtures/site`, served on 127.0.0.1). They cover browser, crawl, search, connect, workflows, hosted server, MCP and CLI.

No test touches the public internet.
