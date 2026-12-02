# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - Unreleased

First pre-release of the library. It has not been published to npm.

### Added

- **Browser automation** over Playwright adapters: launch and CDP connect, contexts, pages, tabs, popups, frames and shadow DOM, navigation manager (redirects, SPA detection, HTTP-error policy, retries), network monitoring with redaction and resource blocking, downloads and uploads with path safety, dialogs, console capture.
- **Smart interaction**: deterministic element targeting by role, name, label and text with explainable ranking, ambiguity errors, `near` and `within`, self-healing locators with confidence thresholds, form inspection and label-based form filling with dry run.
- **Visual inspection**: screenshots, visible-element maps with coordinates, layout inspection, annotation, pixel comparison, and an optional vision-adapter hook.
- **Content extraction**: main content, metadata, OpenGraph, JSON-LD, tables, links, images; text, Markdown, sanitized HTML and JSON output.
- **Search**: crawler (robots.txt, sitemaps, limits, politeness, retries, cancellation, history), SQLite FTS5 index with dedupe, local, sources, hybrid and live modes, source-labeled results, cache, SearXNG adapter, custom sources.
- **Workflows**: JSON workflows with validation, variables, control flow, retries, timeouts, cancellation, checkpoints and resume, history, versions, import and export, permissions, and approval gates.
- **Sessions**: isolated sessions, storage-state persistence, TTL and idle expiry.
- **Security**: SSRF network policy with connection-time checks (egress proxy), metadata-endpoint blocking, consequential-action approval, redaction, safe file handling.
- **Agents**: tool registry with structured results, 15 tools, MCP stdio server, optional local-model client (disabled by default).
- **Hosted mode**: HTTP API with token auth, isolation, rate limits, quotas and a job queue; unified remote SDK; Dockerfile and Compose file.
- **CLI** `bashirweb`, and configuration via files, environment and code with validation.
- `bw.extract(url, { render })`, which works in both local and remote runtimes.
- 12 offline examples; unit and integration test suites against local fixture sites.
- Documentation in `docs/`, checked by `pnpm run docs`, which verifies coverage of config keys, env vars, CLI, tools, routes and step types, resolves links and typechecks every snippet.
- `pnpm bench` local micro-benchmarks.
- Connected browsers (`bw.connect`) check HTTP(S) requests and WebSockets against the network policy **after DNS resolution**, so hostnames that resolve to private or metadata addresses are blocked (a rebinding race remains; launched browsers pin the checked IP). Blocked requests emit `network:blocked`.
- Packaged-install tests (`tests/e2e`, `pnpm test:package`) that use the production bundle from a clean consumer project.

### Fixed

- Markdown output for forms: one label per line, button text kept, no stray whitespace; `<br>` hard breaks and code-block indentation preserved.
- Public type declarations no longer reference `pngjs` (`decodePng` returns a `DecodedImage`), so TypeScript consumers don't need `@types/pngjs`.
- `ensureDataDir` returned a `bashirweb.db` path that nothing used; it now returns the real `search` directory (`DataDirLayout`).

[0.1.0]: https://github.com/CodingWithBashir/BashirWeb/releases/tag/v0.1.0
