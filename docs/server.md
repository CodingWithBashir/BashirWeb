# Hosted server, remote SDK and Docker

The hosted server exposes BashirWeb over HTTP. It is useful when browsers should run on a different machine, for sharing one installation across services, or in containers. It is optional: the library works fully without it.

## Starting a server

```bash
export BASHIRWEB_SERVER_TOKENS="$(openssl rand -hex 24)"     # comma-separate several tokens
bashirweb server start --host 0.0.0.0 --port 7070             # foreground; Ctrl+C to stop
bashirweb server stop                                         # stops a server started from the same data directory
```

or from code:

```ts fragment
import { startServer } from 'bashirweb';

const { server, url } = await startServer({ config: { server: { port: 7070, tokens: [process.env.API_TOKEN!] } } });
// ...
await server.close();
```

**Authentication.** Every `/v1` route needs `Authorization: Bearer <token>`. Tokens must be at least 16 characters and are compared in constant time. Without tokens the server only binds to loopback addresses, and it refuses to start on `0.0.0.0` or a public interface.

**Isolation.** Each token is a separate owner. Sessions, pages, jobs and agent browser state are only visible to the token that created them.

**Limits.**

| Setting                      | Default                       |                                                                                |
| ---------------------------- | ----------------------------- | ------------------------------------------------------------------------------ |
| `server.rateLimit`           | 120 requests / 60 s per token | Sliding window. `x-ratelimit-remaining` on every response, `429` when exceeded |
| `server.maxSessionsPerToken` | 5                             | `429` when exceeded                                                            |
| `server.maxJobsPerToken`     | 20 active jobs                | `429` when exceeded                                                            |
| `server.workerConcurrency`   | 4                             | Jobs executed in parallel; the rest wait in the queue                          |
| Request body                 | 1 MB, JSON only               | `400` otherwise                                                                |

**Network policy.** The server uses `server.allowPrivateNetwork` (default `false`) instead of `network.allowPrivateNetwork`. Callers therefore cannot reach localhost, private ranges or metadata endpoints through the server's browser, crawler or fetcher. Checks happen at connection time, so DNS rebinding is covered too. Trusted internal hosts can be listed in `network.allowedHosts`. Metadata endpoints stay blocked regardless.

**CORS.** Disabled unless `server.corsOrigins` lists origins (`*` allows any).

## HTTP API

Responses are JSON. Errors have the shape `{ "error": { name, code, message, retryable, details? } }`, with secrets redacted and an HTTP status derived from the code:

| Status | Codes                                          |
| ------ | ---------------------------------------------- |
| 400    | `VALIDATION`, `CONFIGURATION`                  |
| 401    | missing or invalid token                       |
| 403    | `SECURITY`, `APPROVAL_REQUIRED`                |
| 404    | `SESSION`, unknown job or route                |
| 409    | `AMBIGUOUS_ELEMENT`                            |
| 422    | `ELEMENT_NOT_FOUND`, `INTERACTION`, `WORKFLOW` |
| 429    | rate limit or quota                            |
| 502    | `NAVIGATION`, `SEARCH`, `CRAWL`                |
| 503    | `BROWSER_LAUNCH`, `BROWSER_CONNECTION`         |
| 504    | `TIMEOUT`                                      |

Every response carries an `x-request-id` header.

| Method and path                               | Body or query                                                                                                                  | Response                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `GET /health`                                 | none                                                                                                                           | `{ status, version, uptimeMs }`. No token needed. With a valid token it also returns `checks` and `queue` |
| `GET /v1/info`                                | none                                                                                                                           | Version, runtime, enabled features                                                                        |
| `POST /v1/search`                             | `{ query, mode?, limit?, page?, domains?, ... }`                                                                               | `SearchResponse` (see [search](search.md#searching))                                                      |
| `GET /v1/search/suggest`                      | `?prefix=&limit=`                                                                                                              | `string[]` — recent queries matching the prefix                                                           |
| `GET /v1/search/history`                      | `?limit=`                                                                                                                      | `Array<{ query, mode, resultCount, createdAt }>` — recent searches, most recent first                     |
| `POST /v1/extract`                            | `{ url, format?: text\|markdown\|html\|json, render? }`                                                                        | Extracted document. `render: true` uses the browser                                                       |
| `POST /v1/crawl`                              | `{ seeds, maxDepth?, maxPages?, concurrency?, perDomainDelay?, sameSite?, useSitemaps?, include?, exclude?, index?, render? }` | `202` with a job record                                                                                   |
| `POST /v1/workflows/run`                      | `{ definition }` or `{ id }`, plus `inputs?` and `session?`                                                                    | `202` with a job record                                                                                   |
| `GET /v1/jobs`                                | none                                                                                                                           | `{ jobs }` for this token                                                                                 |
| `GET /v1/jobs/:id`                            | `?wait=ms` (long-poll, max 60000)                                                                                              | Job record: `id, type, status, progress, result, error, createdAt, startedAt, finishedAt`                 |
| `DELETE /v1/jobs/:id`                         | none                                                                                                                           | `{ cancelled: true }`                                                                                     |
| `POST /v1/sessions`                           | `{ name?, ttl?, idleTimeout? }`                                                                                                | `201` with session info                                                                                   |
| `GET /v1/sessions`                            | none                                                                                                                           | `{ sessions }`                                                                                            |
| `GET /v1/sessions/:id`                        | none                                                                                                                           | Session info including pages                                                                              |
| `DELETE /v1/sessions/:id`                     | none                                                                                                                           | `{ destroyed: true }`                                                                                     |
| `POST /v1/sessions/:id/pages`                 | `{ url? }`                                                                                                                     | `201` with `{ pageId, navigation }`                                                                       |
| `DELETE /v1/sessions/:id/pages/:pageId`       | none                                                                                                                           | `{ closed: true }`                                                                                        |
| `POST /v1/sessions/:id/pages/:pageId/actions` | `{ action, args? }`                                                                                                            | `{ result }`                                                                                              |
| `GET /v1/index/stats`                         | none                                                                                                                           | Search index statistics: `documents`, `duplicates`, `domains`, `topDomains`, `lastIndexedAt`, `backend`   |
| `GET /v1/tools`                               | none                                                                                                                           | Agent tool definitions                                                                                    |
| `POST /v1/tools/:name`                        | tool arguments                                                                                                                 | `AgentResult` (see [agents](agents.md))                                                                   |

Job statuses are `queued`, `running`, `completed`, `failed` and `cancelled`.

### Job progress streaming (WebSocket)

Instead of polling `GET /v1/jobs/:id?wait=...`, clients can open a live WebSocket stream at `WS /v1/ws` to receive job lifecycle events as they happen.

- **Authentication.** Browser WebSocket APIs cannot set custom headers, so the bearer token is passed via the `Sec-WebSocket-Protocol` header as a subprotocol: `bearer.<token>`. Tokens are **never** accepted via the `?token=` query parameter (to avoid leaking them in URLs, logs and browser history). Without tokens (loopback-only servers) no token is required. Invalid or missing tokens are rejected with an `error` frame and the socket is closed (code `4001`).
- **Server frames.** `{ type: 'hello', info }` on connect; `{ type: 'event', event }` for each job event; `{ type: 'pong' }` in reply to a ping; `{ type: 'error', error }` for protocol/validation problems.
- **Job events.** Each event carries `jobId`, `owner`, `type`, `status`, `progress`, `result`, `error` and `timestamp`. A job emits events when it starts running, on every progress update, and when it finishes.
- **Owner isolation.** When tokens are configured, each client only receives events for jobs belonging to its own token.
- **Client frames.** `{ type: 'subscribe', jobId }` filters the stream to a single job; `{ type: 'unsubscribe' }` clears the filter (all owned jobs again); `{ type: 'ping' }` requests a pong. Binary frames and malformed JSON are rejected with a validation error.

A minimal client:

```js
// The browser WebSocket constructor accepts protocols, which sets the
// Sec-WebSocket-Protocol header. Pass 'bearer.<token>' to authenticate.
const ws = new WebSocket(`${wsUrl}/v1/ws`, [`bearer.${token}`]);
ws.onmessage = (msg) => {
  const frame = JSON.parse(msg.data);
  if (frame.type === 'event') console.log(frame.event.status, frame.event.progress);
};
ws.send(JSON.stringify({ type: 'subscribe', jobId }));
```

Page actions: `goto`, `reload`, `back`, `forward`, `url`, `title`, `content`, `click`, `doubleClick`, `hover`, `focus`, `fill`, `type`, `select`, `check`, `uncheck`, `press`, `scroll`, `waitFor`, `extract`, `inspect`, `consoleMessages`, `screenshot` (base64 PNG), `smart.find`, `smart.findAll`, `smart.diagnose`, `smart.click`, `smart.hover`, `smart.fill`, `smart.type`, `smart.press`, `smart.select`, `smart.check`, `smart.uncheck`, `smart.inspect`, `smart.inspectForms`, `smart.inspectForm`, `smart.fillForm`, `visual.inspectLayout`, `visual.getVisibleElements`, `visual.getBoundingBox`, `network.summary`, `network.list`, `network.webSockets`, `ariaSnapshot`, `pdf` (base64, Chromium; `path` is ignored), `count`, `isVisible`, `isHidden`, `isEnabled`, `isDisabled`, `isEditable`, `isChecked`, `inputValue`, `innerText`, `innerHTML`, `getAttribute`, `allTextContents`, `clear`, `setChecked`, `emulateMedia` and `setViewport`. Selector arguments accept the `by.*` builder strings.

```bash
TOKEN=...; API=http://127.0.0.1:7070
curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"query":"pumped storage","mode":"local"}' $API/v1/search
JOB=$(curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"seeds":["https://docs.example.com/"],"maxPages":50}' $API/v1/crawl | jq -r .id)
curl -s -H "authorization: Bearer $TOKEN" "$API/v1/jobs/$JOB?wait=30000"
```

## Remote SDK

The same `BashirWeb` class talks to a server when `runtime: 'remote'`:

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb({
  runtime: 'remote',
  endpoint: process.env.BASHIRWEB_ENDPOINT ?? 'http://127.0.0.1:7070',
  token: process.env.BASHIRWEB_TOKEN ?? '',
  configFile: false,
}).initialize();

const res = await bw.search('pumped storage', { mode: 'local' });
const page = await bw.open('https://example.com'); // RemotePage: same WebPage interface as local pages
await page.smart.click('More information');
const doc = await page.extract({ format: 'json' });
await page.close();
await bw.shutdown();
```

The client refuses to send a token over plain `http://` to anything but a loopback address, so use `https://` (through a reverse proxy) for remote servers.

Errors thrown by the remote client are the same typed classes as locally (`AmbiguousElementError`, `SecurityError` and so on), rebuilt from the server's error payload, so `retryable` and `details` survive the round trip. The CLI accepts `--remote <url>` (with `BASHIRWEB_TOKEN`) for `search`, `crawl`, `extract`, `status` and `workflow run`.

### Local-only features

These features need the local runtime and throw `ConfigurationError` in remote mode:

- `bw.openPage()` (the full `BashirPage`, including `visual.screenshot` buffers, downloads, dialogs and `evaluate`), `bw.browser.*` (`launch`, `launchPersistent`, `connect`, `devices`, `newApiRequest`)
- code execution and server-side files: `evaluate`, `waitForFunction`, `addInitScript`, `exposeFunction`, `addScriptTag`/`addStyleTag`, function-based `mock` handlers, locator handlers, HAR replay/recording, tracing, video, screencasts, coverage and file choosers
- `bw.index.*` (manage the server's index through crawl jobs instead)
- `bw.sessions.save/restore/listSaved`
- workflow storage and history (`bw.workflows.save/get/list/versions/history/resume/...`). `bw.workflows.run` works remotely as a job
- `bw.local`, `bw.ai` and `bw.mcp()`

The remote `WebPage` covers navigation, the selector-based and smart actions, `extract`, `inspect`, `screenshot`, `waitFor`, the `visual` layout methods, element state reads (`count`, `isVisible` … `getAttribute`), `clear`, `setChecked`, `ariaSnapshot`, `pdf`, `emulateMedia` and `setViewport`.

## Dashboard

`pnpm build` also builds the optional web dashboard (`apps/dashboard`, Vue 3 + Vite + Tailwind) into the `bashirweb` package. `bashirweb server start` and `startServer()` then serve it at `/` when `server.dashboard` is `true` (the default). Pass `startServer({ dashboardDir })` to serve another build, or set `server.dashboard: false` to turn it off.

It shows live data from the API only, across 24 sections:

- **Overview:** health status, uptime, active sessions, job queue, index statistics and top domains, available engines, search mode and sources, per-token limits.
- **Search:** queries in any mode, with source labels (`index`, `source`, `live`, `cache`), provider status, scores only when a provider reported one, and dates only when stated.
- **Suggestions** and **Search history:** prefix-based query suggestions and recent searches.
- **Extract:** extract a page as markdown, text, html or json (optionally rendered in the browser).
- **Crawl** and **Workflows:** start crawls (robots.txt is always respected) and run workflow definitions, following progress.
- **Jobs** and **Job detail:** the job queue, plus a single job's live progress over the WebSocket stream (with polling fallback).
- **Sessions** and **Session detail:** list and close sessions (with confirmation), inspect a session's pages, and run page actions.
- **Page actions** and **Pages:** the full page-action reference and cross-session page management.
- **Agent tools** and **Tool runner:** list tool definitions and call a tool with JSON arguments.
- **Index**, **Health**, **Info**, **Queue**, **Engines** and **Sources:** detailed index statistics, health checks, server info/engines/limits, queue stats and search-source status.
- **Activity:** a combined recent-activity feed across jobs and sessions.
- **Security:** approval policy and network policy (private-network access, allowed/blocked hosts).
- **About:** version and dashboard overview.

When the server has tokens, the dashboard asks for one and keeps it in `sessionStorage` for that tab only. Static files are public (they contain no data); every API call needs the token. Pages are served with a strict Content-Security-Policy (`default-src 'self'`, no framing). Page content from the web is always rendered as text, and only `http(s)` links are clickable.

For development, `pnpm dashboard:dev` starts Vite with hot reload and proxies `/v1` and `/health` to `BASHIRWEB_DASHBOARD_API` (default `http://127.0.0.1:7070`).

## Docker

```bash
export BASHIRWEB_SERVER_TOKENS="$(openssl rand -hex 24)"
docker compose -f docker/docker-compose.yml up --build -d
curl -s http://127.0.0.1:7070/health
```

The image (`docker/Dockerfile`):

- multi-stage build on `node:22-bookworm-slim`, with the production bundle produced by `pnpm deploy --prod`
- Chromium and its system libraries installed with `bashirweb browser install --with-deps chromium`
- runs as an unprivileged `bashirweb` user, with data in the `/data` volume
- listens on `0.0.0.0:7070` with JSON logs
- has a `HEALTHCHECK` on `/health`
- serves the dashboard at `/` and includes `pg`, so `BASHIRWEB_INDEX_BACKEND=postgres` works without rebuilding

The Compose file publishes the port on `127.0.0.1` only. Put a TLS-terminating reverse proxy in front for remote access. Chromium needs `shm_size: 1gb`, which is already set.

**SearXNG.** `--profile searxng` also starts a SearXNG container with JSON enabled (`docker/searxng/settings.yml`). Uncomment `BASHIRWEB_SEARXNG_URL: http://searxng:8080` and `BASHIRWEB_ALLOWED_HOSTS: searxng` in the Compose file. The second line is required because the hosted network policy blocks private container addresses. Change `server.secret_key` in `docker/searxng/settings.yml` before exposing SearXNG anywhere.

**PostgreSQL.** `--profile postgres` also starts PostgreSQL 16 with a `bashirweb-pg` volume. Set `BASHIRWEB_POSTGRES_PASSWORD` and uncomment `BASHIRWEB_INDEX_BACKEND` and `BASHIRWEB_POSTGRES_URL` in the Compose file. No `allowedHosts` entry is needed: the index connects directly, and the network policy only governs fetching web content. The index creates its table lazily, so searches fail with a clear error until PostgreSQL is accepting connections.

**Smoke test.** `scripts/docker-smoke.mjs` checks a running server end to end. It verifies health and auth, the dashboard and CSP, a crawl job (robots.txt respected), search and index stats, a browser session with `smart.fill` and a real screenshot, and SSRF blocks for metadata and loopback. CI runs it against the freshly built image with each index backend:

```bash
BW_URL=http://127.0.0.1:7070 BW_TOKEN=... FIXTURES_URL=http://fixtures:8080 node scripts/docker-smoke.mjs
```

`FIXTURES_URL` is the fixture site (`tests/fixtures/site`) as reachable from the server. Its host must be in `BASHIRWEB_ALLOWED_HOSTS`. Set `EXPECT_BACKEND=postgres` for a PostgreSQL-backed server.

## Deployment checklist

- Set strong tokens (`openssl rand -hex 24`) via `BASHIRWEB_SERVER_TOKENS` or a secret store, never in committed config files.
- Keep `server.allowPrivateNetwork: false` unless every caller is trusted.
- Terminate TLS in a reverse proxy, because the server speaks plain HTTP.
- Persist `/data` (index, sessions, workflow history). Session state files are written with mode `0600`.
- Size `workerConcurrency` and `maxSessionsPerToken` to available memory. Each browser context costs roughly 50 to 150 MB.
- Monitor `GET /health` (and with a token, `checks` and `queue`).
