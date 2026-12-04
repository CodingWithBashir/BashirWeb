# Configuration reference

All keys are optional in user configuration. The defaults below are what `bashirweb config` prints for an empty configuration. Validation is strict: unknown keys and out-of-range values throw `ConfigurationError`.

```ts
import { defineConfig } from 'bashirweb';

export default defineConfig({
  browser: { headless: true },
  search: { sources: [{ type: 'searxng', name: 'searxng', url: 'http://localhost:8888' }] },
});
```

## `runtime`

| Key                | Default        | Description                                                                                                              |
| ------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `runtime.mode`     | `"local"`      | `"local"` runs browsers in-process; `"remote"` talks to a BashirWeb server.                                              |
| `runtime.endpoint` | none           | Server URL. Required when `mode` is `"remote"`.                                                                          |
| `runtime.token`    | none           | Bearer token for the remote server. Redacted by `getConfig()`.                                                           |
| `runtime.dataDir`  | `./.bashirweb` | Index, sessions, workflows, downloads, crawl history. Saved session state is written with mode 0600 in a 0700 directory. |

## `browser`

| Key                         | Default                        | Description                                                                                         |
| --------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------- |
| `browser.engine`            | `"chromium"`                   | `"chromium"`, `"firefox"` or `"webkit"`.                                                            |
| `browser.headless`          | `true`                         | Run without a visible window.                                                                       |
| `browser.timeout`           | `30000`                        | Default action timeout (ms).                                                                        |
| `browser.navigationTimeout` | `30000`                        | Default navigation timeout (ms).                                                                    |
| `browser.executablePath`    | none                           | Use a specific browser binary (Chromium also reads `BASHIRWEB_CHROMIUM_PATH`).                      |
| `browser.channel`           | none                           | Playwright channel such as `"chrome"` or `"msedge"`.                                                |
| `browser.args`              | `[]`                           | Extra browser command-line arguments.                                                               |
| `browser.viewport`          | `{ width: 1280, height: 800 }` | Default viewport for new contexts.                                                                  |
| `browser.deviceScaleFactor` | `1`                            | Device pixel ratio for new contexts.                                                                |
| `browser.userAgent`         | none                           | Override the user agent. BashirWeb never rotates or spoofs user agents automatically.               |
| `browser.locale`            | none                           | Context locale, e.g. `"rw-RW"`.                                                                     |
| `browser.slowMo`            | `0`                            | Slow every operation down by N ms (debugging).                                                      |
| `browser.maxContexts`       | `20`                           | Maximum simultaneous contexts per browser.                                                          |
| `browser.testIdAttribute`   | `"data-testid"`                | Attribute `getByTestId()` / `by.testId()` match (like Playwright's `selectors.setTestIdAttribute`). |

## `search`

| Key                   | Default    | Description                                                                                                          |
| --------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------- |
| `search.enabled`      | `true`     | When `false`, `search()` (and the `web_search` tool and `/v1/search`) throw `ConfigurationError`.                    |
| `search.mode`         | `"hybrid"` | Default mode: `"local"`, `"sources"`, `"hybrid"` or `"live"`. See [search.md](search.md#modes).                      |
| `search.defaultLimit` | `10`       | Results per page.                                                                                                    |
| `search.cacheTtl`     | `3600000`  | Result cache lifetime (ms); `0` disables caching.                                                                    |
| `search.sources`      | `[]`       | External sources (below).                                                                                            |
| `search.indexBackend` | `"sqlite"` | `"sqlite"` (FTS5 file in the data dir) or `"postgres"` (needs `search.postgresUrl` and the `pg` package).            |
| `search.postgresUrl`  | none       | `postgres://user:pass@host:5432/db` for the Postgres backend. Credentials are redacted by `getConfig()` and in logs. |

Each entry in `search.sources`:

| Key                            | Description                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------- |
| `search.sources[].type`        | `"searxng"`, or `"custom"` for adapters registered in code with `bw.local.search.registerSource()`. |
| `search.sources[].name`        | Unique name, shown in result attribution.                                                           |
| `search.sources[].url`         | Base URL (required for `searxng`).                                                                  |
| `search.sources[].enabled`     | Set `false` to keep the entry but skip it.                                                          |
| `search.sources[].timeout`     | Request timeout (ms).                                                                               |
| `search.sources[].weight`      | Multiplier in hybrid fusion (default 1).                                                            |
| `search.sources[].minInterval` | Minimum ms between requests to this source.                                                         |

## `mcp`

Configuration for the Model Context Protocol server (`bw.mcp()`).

| Key             | Default | Description                                                                                                  |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `mcp.enabled`   | `true`  | When `false`, the MCP server is disabled.                                                                    |
| `mcp.authToken` | none    | Token required for `tools/call`, `resources/read` and `prompts/get`. Clients pass it via `params.authToken`. |

## `crawler`

| Key                      | Default                                                             | Description                                                                                |
| ------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `crawler.enabled`        | `true`                                                              | When `false`, `crawl()` (and the `crawl` tool and `/v1/crawl`) throw `ConfigurationError`. |
| `crawler.maxDepth`       | `3`                                                                 | Link depth from the seeds.                                                                 |
| `crawler.maxPages`       | `100`                                                               | Page budget per crawl.                                                                     |
| `crawler.concurrency`    | `4`                                                                 | Parallel fetches across hosts.                                                             |
| `crawler.perDomainDelay` | `500`                                                               | Minimum ms between requests to one host. A larger robots.txt `Crawl-delay` wins.           |
| `crawler.respectRobots`  | `true`                                                              | Obey robots.txt. Agent tools cannot turn this off when it is on.                           |
| `crawler.userAgent`      | `BashirWebBot/0.1 (+https://github.com/CodingWithBashir/BashirWeb)` | Identifies the crawler honestly.                                                           |
| `crawler.timeout`        | `15000`                                                             | Per-request timeout (ms).                                                                  |
| `crawler.retries`        | `2`                                                                 | Retries for transient failures (5xx, 429, network).                                        |
| `crawler.sameSite`       | `true`                                                              | Stay on the seed hosts and their subdomains.                                               |
| `crawler.maxBytes`       | `5242880`                                                           | Maximum body size per page (larger bodies are truncated and flagged).                      |
| `crawler.useSitemaps`    | `true`                                                              | Seed the queue from robots.txt sitemaps and `/sitemap.xml`.                                |

## `network`

| Key                              | Default | Description                                                                                                                            |
| -------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `network.allowPrivateNetwork`    | `true`  | Allow RFC 1918, ULA, link-local and CGNAT destinations in **local** mode. The hosted server uses `server.allowPrivateNetwork` instead. |
| `network.allowLocalhost`         | `true`  | Allow loopback destinations in local mode.                                                                                             |
| `network.blockMetadataEndpoints` | `true`  | Always block cloud metadata services (169.254.169.254, fd00:ec2::254, metadata.google.internal …).                                     |
| `network.allowedHosts`           | `[]`    | Hosts that are always allowed (supports `*.example.com`).                                                                              |
| `network.blockedHosts`           | `[]`    | Hosts that are always blocked.                                                                                                         |
| `network.blockResources`         | `[]`    | Resource types to block in pages: `image`, `media`, `font`, `stylesheet`, `script`, `xhr`, `fetch`, `websocket`, `other`.              |
| `network.maxRedirects`           | `10`    | Redirect limit for HTTP fetches and navigations.                                                                                       |

## `security`

| Key                                    | Default                                                                               | Description                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `security.approval.mode`               | `"deny"`                                                                              | Consequential actions: `"deny"` (throw `ApprovalRequiredError`), `"prompt"` (ask `approvalHandler`) or `"allow"` (not recommended).                                                                                                                                                                                                                    |
| `security.approval.guardSelectors`     | `false`                                                                               | Guard local `page.locator()` / `getBy*()` actions (click, press Enter, check …) like smart actions: consequential elements need approval. Per call: `{ guardConsequential: true }`.                                                                                                                                                                    |
| `security.approval.sites`              | `[]`                                                                                  | Declarative per-site rules for the policy engine: `{ match, categories?, patterns?, note? }`. Marks categories or extra keyword patterns consequential on a matching origin.                                                                                                                                                                           |
| `security.approval.localizations`      | _(all)_                                                                               | Locale codes to enable from the built-in localisation tables (`fr`, `es`, `de`, `zh`, `pt`, `it`, `nl`, `ru`, `ja`, `ko`, `ar`). Omit to enable all.                                                                                                                                                                                                   |
| `security.downloads.enabled`           | `true`                                                                                | Accept downloads. Files are saved under `dataDir/downloads` with sanitized names.                                                                                                                                                                                                                                                                      |
| `security.downloads.maxBytes`          | `209715200`                                                                           | Maximum download size.                                                                                                                                                                                                                                                                                                                                 |
| `security.downloads.blockedExtensions` | `.exe .msi .bat .cmd .scr .ps1 .vbs .jar .com .pif .dll .app .dmg .pkg .deb .rpm .sh` | Extensions that are refused.                                                                                                                                                                                                                                                                                                                           |
| `security.uploads.allowedDirs`         | `[]`                                                                                  | Directories files may be uploaded from. Empty means uploads are refused.                                                                                                                                                                                                                                                                               |
| `security.outputs.allowedDirs`         | `[]`                                                                                  | Directories screenshots, PDFs, videos, traces, HAR, storage-state files, coverage and saved downloads may be written to. The data directory is always allowed; empty means no restriction (the hosted server always confines outputs to the data directory). Symlinked ancestors are resolved before the check.                                        |
| `security.codeExecution`               | `true`                                                                                | Allow APIs that run caller-supplied code in the page: `evaluate`, `addInitScript`, `addScriptTag`, `exposeFunction`, `waitForFunction`, `locator.evaluate(All)`, `frame.evaluate`. `false` makes them throw `SecurityError`; BashirWeb's own features (smart actions, extraction, inspection) keep working. Never available through the hosted server. |

## `artifacts`

Retention and quotas for files under the data directory (see [Artifacts](browser.md#artifacts)). `0` disables a limit; with any limit set, BashirWeb prunes at startup and after each artifact it writes. Files younger than one minute are never pruned, and files outside the data directory are never touched.

| Key                       | Default | Description                                                                 |
| ------------------------- | ------- | --------------------------------------------------------------------------- |
| `artifacts.maxAgeHours`   | `0`     | Delete artifacts older than this many hours.                                |
| `artifacts.maxTotalBytes` | `0`     | Keep the total size under this many bytes, deleting the oldest files first. |
| `artifacts.maxFiles`      | `0`     | Keep at most this many files, deleting the oldest first.                    |

## `recovery`

| Key                                   | Default | Description                                                         |
| ------------------------------------- | ------- | ------------------------------------------------------------------- |
| `recovery.enabled`                    | `true`  | Re-locate elements when a remembered target changed (self-healing). |
| `recovery.minConfidence`              | `0.8`   | Minimum fingerprint similarity to accept a recovered element.       |
| `recovery.consequentialMinConfidence` | `0.95`  | Stricter threshold for consequential actions.                       |
| `recovery.maxAttempts`                | `2`     | Recovery attempts per action.                                       |

## `sessions`

| Key                       | Default   | Description                                                                                                                                                               |
| ------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions.ttl`            | `0`       | Absolute session lifetime (ms); `0` means no limit.                                                                                                                       |
| `sessions.idleTimeout`    | `1800000` | Expire sessions idle for this long (ms); `0` disables.                                                                                                                    |
| `sessions.persist`        | `true`    | Allow `sessions.save()` to write cookies and localStorage to disk (mode 0600). `false` refuses.                                                                           |
| `sessions.persistRecords` | `true`    | Automatically persist session metadata (id, name, owner, metadata) so session records survive a restart and can be listed/restored. `false` keeps records in memory only. |

## `ai` (optional, off by default)

| Key           | Default                          | Description                                                                |
| ------------- | -------------------------------- | -------------------------------------------------------------------------- |
| `ai.enabled`  | `false`                          | Enables `bw.ai`. Nothing else depends on it.                               |
| `ai.provider` | none                             | `"ollama"` or `"openai-compatible"` (llama.cpp server, LM Studio, vLLM …). |
| `ai.endpoint` | Ollama: `http://127.0.0.1:11434` | Base URL. Required for `openai-compatible`.                                |
| `ai.model`    | none                             | Model name, e.g. `"llama3.2"`.                                             |
| `ai.timeout`  | `60000`                          | Request timeout (ms).                                                      |

A bearer token for OpenAI-compatible servers is read from `BASHIRWEB_AI_API_KEY` only, never from config files.

## `logging`

| Key              | Default    | Description                                                                           |
| ---------------- | ---------- | ------------------------------------------------------------------------------------- |
| `logging.level`  | `"warn"`   | `debug`, `info`, `warn`, `error` or `silent`.                                         |
| `logging.format` | `"pretty"` | `"pretty"` or `"json"` (one object per line on stderr). Secrets are redacted in both. |

## `server`

| Key                          | Default                         | Description                                                                              |
| ---------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| `server.host`                | `"127.0.0.1"`                   | Bind address. Non-loopback addresses require `server.tokens`.                            |
| `server.port`                | `7070`                          | Port (`0` picks a free port).                                                            |
| `server.tokens`              | `[]`                            | Accepted bearer tokens (at least 16 characters each). Each token is an isolated tenant.  |
| `server.rateLimit`           | `{ windowMs: 60000, max: 120 }` | Sliding-window limit per token.                                                          |
| `server.maxSessionsPerToken` | `5`                             | Concurrent browser sessions per token.                                                   |
| `server.workerConcurrency`   | `4`                             | Jobs (crawls, workflows) running at once.                                                |
| `server.maxJobsPerToken`     | `20`                            | Queued and running jobs per token.                                                       |
| `server.allowPrivateNetwork` | `false`                         | Let hosted clients reach private and loopback addresses. Keep `false` on shared servers. |
| `server.corsOrigins`         | `[]`                            | Origins allowed for browser clients (`["*"]` for any).                                   |
| `server.dashboard`           | `true`                          | Serve a built dashboard at `/` when one is provided to `startServer({ dashboardDir })`.  |

## `test`

Options for the `bw test` command and the `@bashirweb/testing` runner.

| Key                                  | Default                            | Description                                                                        |
| ------------------------------------ | ---------------------------------- | ---------------------------------------------------------------------------------- |
| `test.testDir`                       | `"tests"`                          | Directory scanned for test files.                                                  |
| `test.testMatch`                     | `["**/*.test.ts", "**/*.spec.ts"]` | Glob patterns for test files.                                                      |
| `test.testIgnore`                    | `[]`                               | Glob patterns excluded from discovery.                                             |
| `test.timeout`                       | `30000`                            | Per-test timeout (ms).                                                             |
| `test.expectTimeout`                 | `5000`                             | Default `expect` web-matcher timeout (ms).                                         |
| `test.retries`                       | `0`                                | Retries for failed tests.                                                          |
| `test.workers`                       | `1`                                | Worker processes (reserved for future parallel execution).                         |
| `test.fullyParallel`                 | `false`                            | Run all tests in every file in parallel (reserved).                                |
| `test.forbidOnly`                    | `false`                            | Fail the run when `test.only` is present.                                          |
| `test.projects`                      | `[]`                               | Named projects with their own `testDir`, `testMatch` and `use` overrides.          |
| `test.browsers`                      | `["chromium"]`                     | Engines available to the built-in browser fixtures.                                |
| `test.devices`                       | `[]`                               | Emulated device names (from `browsers.devices()`) for the browser fixtures.        |
| `test.outputDir`                     | `"test-results"`                   | Directory for reports, traces, screenshots and attachments.                        |
| `test.reporter`                      | `"list"`                           | `"list"` or `"json"`.                                                              |
| `test.tags`                          | `[]`                               | Tags that filter the run when `--tags` is not given.                               |
| `test.env`                           | `{}`                               | Extra environment variables exposed to tests.                                      |
| `test.trace`                         | `"off"`                            | `"off"`, `"on"` or `"retain-on-failure"`.                                          |
| `test.screenshot`                    | `"only-on-failure"`                | `"off"`, `"on"`, `"only-on-failure"`.                                              |
| `test.video`                         | `"off"`                            | `"off"`, `"on"`, `"retain-on-failure"`.                                            |
| `test.use`                           | `{}`                               | Fixture overrides applied to every test (e.g. `{ browser: { headless: false } }`). |
| `test.baseURL`                       | `undefined`                        | Base URL prepended to relative navigation URLs in tests.                           |
| `test.globalSetup`                   | `undefined`                        | Path to a module with a default export run once before the suite.                  |
| `test.globalTeardown`                | `undefined`                        | Path to a module with a default export run once after the suite.                   |
| `test.webServer.command`             | `undefined`                        | Command to start before the run (e.g. a dev server).                               |
| `test.webServer.url`                 | `undefined`                        | URL polled until the web server is reachable.                                      |
| `test.webServer.timeout`             | `60000`                            | Startup timeout for `test.webServer` (ms).                                         |
| `test.webServer.reuseExistingServer` | `false`                            | Reuse an already-running server instead of starting a new one.                     |
| `test.webServer.cwd`                 | `baseDir`                          | Working directory for `test.webServer.command`.                                    |
| `test.storageState`                  | `undefined`                        | Storage state (object or path) restored into every browser context.                |

## Environment variables

| Variable                             | Maps to                                                  |
| ------------------------------------ | -------------------------------------------------------- |
| `BASHIRWEB_RUNTIME`                  | `runtime.mode`                                           |
| `BASHIRWEB_ENDPOINT`                 | `runtime.endpoint`                                       |
| `BASHIRWEB_TOKEN`                    | `runtime.token`                                          |
| `BASHIRWEB_DATA_DIR`                 | `runtime.dataDir`                                        |
| `BASHIRWEB_BROWSER`                  | `browser.engine`                                         |
| `BASHIRWEB_HEADLESS`                 | `browser.headless` (`true`/`false`/`1`/`0`)              |
| `BASHIRWEB_CHROMIUM_PATH`            | `browser.executablePath`                                 |
| `BASHIRWEB_TIMEOUT`                  | `browser.timeout`                                        |
| `BASHIRWEB_SEARCH_MODE`              | `search.mode`                                            |
| `BASHIRWEB_SEARXNG_URL`              | adds a SearXNG source named `searxng`                    |
| `BASHIRWEB_INDEX_BACKEND`            | `search.indexBackend`                                    |
| `BASHIRWEB_POSTGRES_URL`             | `search.postgresUrl`                                     |
| `BASHIRWEB_MCP_ENABLED`              | `mcp.enabled`                                            |
| `BASHIRWEB_MCP_AUTH_TOKEN`           | `mcp.authToken`                                          |
| `BASHIRWEB_LOG_LEVEL`                | `logging.level`                                          |
| `BASHIRWEB_LOG_FORMAT`               | `logging.format`                                         |
| `BASHIRWEB_APPROVAL_MODE`            | `security.approval.mode`                                 |
| `BASHIRWEB_ALLOW_PRIVATE_NETWORK`    | `network.allowPrivateNetwork`                            |
| `BASHIRWEB_ALLOWED_HOSTS`            | `network.allowedHosts` (comma-separated)                 |
| `BASHIRWEB_BLOCKED_HOSTS`            | `network.blockedHosts` (comma-separated)                 |
| `BASHIRWEB_SERVER_HOST`              | `server.host`                                            |
| `BASHIRWEB_SERVER_PORT`              | `server.port`                                            |
| `BASHIRWEB_SERVER_TOKENS`            | `server.tokens` (comma-separated)                        |
| `BASHIRWEB_WORKER_CONCURRENCY`       | `server.workerConcurrency`                               |
| `BASHIRWEB_AI_ENABLED`               | `ai.enabled`                                             |
| `BASHIRWEB_AI_PROVIDER`              | `ai.provider`                                            |
| `BASHIRWEB_AI_ENDPOINT`              | `ai.endpoint`                                            |
| `BASHIRWEB_AI_MODEL`                 | `ai.model`                                               |
| `BASHIRWEB_SESSIONS_PERSIST_RECORDS` | `sessions.persistRecords`                                |
| `BASHIRWEB_AI_API_KEY`               | bearer token for `bw.ai` (not part of the config object) |
