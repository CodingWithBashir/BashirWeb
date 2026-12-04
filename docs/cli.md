# CLI reference

The `bashirweb` command is installed with the `bashirweb` package (`npx bashirweb ...`, or `pnpm bashirweb ...` inside this repository after `pnpm build`).

```text
bashirweb <command> [options]
```

## Global options

| Option             | Description                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| `--config <file>`  | Use a specific config file instead of searching the current directory                                 |
| `--data-dir <dir>` | Override `runtime.dataDir`                                                                            |
| `--remote <url>`   | Use a hosted server. The token is read from `BASHIRWEB_TOKEN`                                         |
| `--json`           | Machine-readable output. Errors are printed as `{ "error": { name, code, message, retryable, ... } }` |
| `-h`, `--help`     | Show help                                                                                             |

The exit code is `0` on success and `1` on any error. Error messages are redacted and may include a `Hint:` line.

## Commands

### `init [--force]`

Creates `bashirweb.config.json` in the current directory with the main options, and adds `.bashirweb/` (the default data directory) to `.gitignore`. It refuses to overwrite an existing config file unless `--force` is given.

### `version`, `config [--json]`

`version` prints the package version. `config` prints the fully resolved configuration (defaults ← file ← environment) with secrets redacted.

### `doctor`

Checks:

- Node.js 22.16+ on the 22.x line, or 24+ (`node:sqlite` with FTS5)
- SQLite FTS5 support in `node:sqlite`
- the configuration and data directory
- the detected browser engines, with an actual launch test of the configured engine
- every configured search source (SearXNG JSON API reachability)

In remote mode it checks the server instead. The command exits with `1` if a required check fails. Missing optional engines don't count.

### `status [--json]`

Shows index statistics, recent crawls and whether a server started from this data directory is running. With `--remote`, it shows the server's health.

### `search <query> [--mode m] [--limit n] [--page n] [--json]`

Searches with `local`, `sources`, `hybrid` (default) or `live` mode. Each result line shows its source label (`index`, `source`, `live` or `cache`). Works with `--remote`.

### `crawl <url...> [--depth n] [--max-pages n] [--delay ms] [--no-sitemaps] [--render] [--json]`

Crawls the seed URLs into the local index, respecting robots.txt, and prints a summary (fetched, skipped, blocked and failed pages). `--delay` sets the per-host delay, and `--render` loads pages in the browser. Works with `--remote` (as a server job).

### `index add <url>`, `index stats`

Fetches and indexes a single URL, or prints index statistics. Local only.

### `extract <url> [--format markdown|text|html|json] [--render]`

Fetches a page and prints the extracted content. Plain HTTP by default, with the network policy and robots.txt applied. `--render` uses the browser. Works with `--remote`.

### `browser list`, `browser launch [url] [--engine e] [--headed]`, `browser install [engine...] [--with-deps]`

- `list` shows which engines (chromium, firefox, webkit) are available and where they come from.
- `launch` starts a browser, optionally opening a URL, and keeps it running until Ctrl+C. `--headed` shows the window.
- `install` downloads browsers matching the bundled Playwright version (default: chromium). Add `ffmpeg` to the list for video recording (`recordVideo`, screencasts written to a file). `--with-deps` also installs system libraries, which needs root on Debian/Ubuntu.

### `artifacts list [kind] [--json]`, `artifacts stats`, `artifacts prune`, `artifacts delete <id>`

Manage the files BashirWeb wrote under the data directory: downloads, screenshots, traces, HAR, videos, PDFs, coverage and storage-state files. `list` prints them newest first (optionally one kind), `stats` sums files and bytes per kind, `prune` applies `artifacts.maxAgeHours`, `artifacts.maxTotalBytes` and `artifacts.maxFiles` now (no limits configured means nothing is deleted), and `delete` removes one artifact by the id `list` printed. Ids are relative to the data directory and cannot escape it; files you saved elsewhere are never listed or deleted.

```bash
bashirweb artifacts list traces
bashirweb artifacts stats --json
bashirweb artifacts delete screenshots/home.png
```

### `workflow validate <file>`, `workflow run <file|id> [--input k=v]...`, `workflow list`, `workflow history`

Validates a workflow JSON file and prints any issues with their paths, or runs a workflow from a file or by saved id. Inputs are given as `--input key=value` and coerced to the declared types. `run` prints each step's outcome and exits with `1` unless the run completes, so it can gate CI jobs. `list` and `history` show saved workflows and recent runs. `run` works with `--remote`. See [workflows](workflows.md).

### `server start [--host h] [--port p]`, `server stop`

Runs the hosted HTTP API in the foreground and records its PID in the data directory. `server stop` signals that process. Without `server.tokens` the server only binds to loopback. See [server](server.md).

### `mcp`

Serves the agent tools over the Model Context Protocol on stdio. See [agents](agents.md#mcp-server).

### `test [files...] [--grep <re>] [--grep-invert] [--tags a,b] [--project <n>] [--bail] [--list] [--timeout ms] [--retries n] [--workers n] [--reporter <name>] [--browser <engine>]`

Runs the BashirWeb test framework (the `@bashirweb/testing` package). Test files are discovered from the `test` section of the config (`bashirweb.config.json`) and loaded in the current process. Fixtures, `expect` web matchers, `test.step()`, grep/tag filtering and reporters work the same as the standalone runner. Pass explicit file paths to run a subset; `--list` prints the discovered tests without running them.

```bash
bashirweb test                                  # run everything discovered
bashirweb test tests/auth.test.ts              # run a single file
bashirweb test --grep "login" --tags smoke      # filter by title and tag
bashirweb test --browser firefox --reporter list
```

### `trace view <file.zip> [--host h] [--port p]`

Serves the offline Trace Viewer for a recorded trace ZIP (as written by `context.tracing.stop()`). Parses the archive and serves a self-contained HTML viewer over HTTP: an action timeline, screencast frame playback with a scrubber, log entries and network events. Binds to `0.0.0.0` by default so it works in containers. Press Ctrl+C to stop.

```bash
bashirweb trace view test-results/trace.zip
bashirweb trace view trace.zip --port 9222
```

## Examples

```bash
bashirweb init
bashirweb crawl https://docs.example.com/ --depth 2 --max-pages 100
bashirweb search "rate limits" --mode local --limit 5
bashirweb extract https://example.com/post --format json > post.json
bashirweb workflow run ./checkout-test.json --input sku=ABC-1
BASHIRWEB_TOKEN=... bashirweb --remote http://127.0.0.1:7070 search "rate limits" --json
```
