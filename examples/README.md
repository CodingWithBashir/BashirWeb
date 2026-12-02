# Examples

Twelve runnable examples. Each one starts the bundled offline demo site (`examples/_shared.ts`, which serves `tests/fixtures/site` on 127.0.0.1), uses a temporary data directory, and cleans up after itself. None of them touch the public internet or need API keys.

```bash
pnpm install && pnpm build
pnpm examples              # run all 12 and report pass/fail
pnpm examples 07           # run the ones whose file name contains "07"
npx tsx --tsconfig tsconfig.tests.json examples/02-smart-interaction.ts   # run one directly
```

A Chromium is required (`npx bashirweb browser install chromium`, or set `BASHIRWEB_CHROMIUM_PATH`).

| #   | File                                                                     | Shows                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01  | [01-basic-browser.ts](01-basic-browser.ts)                               | Launch Chromium, navigate, read title and content, take a screenshot, close cleanly                                                                                                                                                   |
| 02  | [02-smart-interaction.ts](02-smart-interaction.ts)                       | Target elements by role, label and text; `AmbiguousElementError` instead of guessing; disambiguating with `near` and `within`                                                                                                         |
| 03  | [03-forms-and-approval.ts](03-forms-and-approval.ts)                     | Inspect forms, dry-run the field mapping, fill; consequential actions denied by default, then decided by an approval handler                                                                                                          |
| 04  | [04-crawl-and-search.ts](04-crawl-and-search.ts)                         | robots.txt- and sitemap-aware crawl into the SQLite FTS5 index, then local search with source labels                                                                                                                                  |
| 05  | [05-hybrid-search-searxng.ts](05-hybrid-search-searxng.ts)               | Hybrid search merging the local index with a SearXNG source. Uses a SearXNG-compatible endpoint on the demo site unless `BASHIRWEB_SEARXNG_URL` points to your own instance ([search.md](../docs/search.md#searxng-optional-keyless)) |
| 06  | [06-content-extraction.ts](06-content-extraction.ts)                     | Metadata, headings, tables, links and JSON-LD as JSON, Markdown and text, from a rendered page and from raw HTML                                                                                                                      |
| 07  | [07-visual-inspection.ts](07-visual-inspection.ts)                       | Screenshots, visible-element maps, layout inspection, annotation and pixel comparison, with no CV model                                                                                                                               |
| 08  | [08-workflow.ts](08-workflow.ts)                                         | Define, validate, save (versioned), run and export a JSON workflow                                                                                                                                                                    |
| 09  | [09-workflow-cancel-resume.ts](09-workflow-cancel-resume.ts)             | Timeouts, cancellation and resuming from the last checkpoint                                                                                                                                                                          |
| 10  | [10-sessions.ts](10-sessions.ts)                                         | Isolated sessions with separate cookies and storage, save and restore                                                                                                                                                                 |
| 11  | [11-hosted-server-and-remote-sdk.ts](11-hosted-server-and-remote-sdk.ts) | Start the HTTP API in-process and drive it with the same SDK in remote mode ([server.md](../docs/server.md))                                                                                                                          |
| 12  | [12-agent-tools-and-mcp.ts](12-agent-tools-and-mcp.ts)                   | Agent tools with structured results, and the same tools over MCP JSON-RPC ([agents.md](../docs/agents.md))                                                                                                                            |

The examples are typechecked by `pnpm typecheck`, and `pnpm examples` runs them all. Both are part of the release checks.
