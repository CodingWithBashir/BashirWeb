# API reference

This is the reference for BashirWeb's public API. The main entry point is the `BashirWeb` facade,
which unifies the browser, search, crawling, extraction, workflow and agent subsystems behind one
object. Most applications only touch the facade and the page object it returns.

All examples assume a local-runtime instance:

```ts
import { BashirWeb } from 'bashirweb';
const bw = await new BashirWeb().initialize();
```

## `BashirWeb` (facade)

The facade is the primary surface. Construct it with `new BashirWeb(options)` and call `initialize()`.

### Construction and lifecycle

| Member         | Signature                     | Description                                                                   |
| -------------- | ----------------------------- | ----------------------------------------------------------------------------- |
| `initialize()` | `() => Promise<void>`         | Prepare the runtime (data dir, browsers, index). Required before other calls. |
| `shutdown()`   | `() => Promise<void>`         | Stop browsers, close the index, release resources.                            |
| `health()`     | `() => Promise<HealthReport>` | Runtime health and per-check status.                                          |
| `getConfig()`  | `() => ResolvedConfig`        | The resolved configuration (secrets redacted).                                |
| `getVersion()` | `() => string`                | The BashirWeb version.                                                        |

### Browser and pages

| Member                    | Signature                                                                                      | Description                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `browser`                 | `{ launch, launchPersistent, connect, list, devices, device, newApiRequest, closeAll }`        | Browser manager access. Local runtime only.                                         |
| `open(url?, options)`     | `(url?: string, options: { session?: string }) => Promise<WebPage>`                            | Open a basic page (remote-capable).                                                 |
| `openPage(url?, options)` | `(url?: string, options: { session?: string \| BrowserSession }) => Promise<BashirPage>`       | Open a full-featured local page. Local runtime only.                                |
| `connect(endpoint)`       | `(endpoint: string) => Promise<BashirBrowser>`                                                 | Attach to an existing browser over CDP/WebSocket. Local runtime only.               |
| `login(options)`          | `(options: LoginOptions & { session? }) => Promise<{ result: LoginResult; page: BashirPage }>` | Log in with authorised credentials (human-in-the-loop CAPTCHA). Local runtime only. |

### Sessions

| Member     | Signature                                       | Description                                                  |
| ---------- | ----------------------------------------------- | ------------------------------------------------------------ |
| `sessions` | `{ create, get, list, destroy, save, restore }` | Session manager. Isolation, storage-state save/restore, TTL. |

### Search

| Member                    | Signature                                                             | Description                             |
| ------------------------- | --------------------------------------------------------------------- | --------------------------------------- |
| `search(query, options?)` | `(query: string, options?: SearchOptions) => Promise<SearchResponse>` | Query the index and/or live sources.    |
| `suggest(prefix, limit?)` | `(prefix: string, limit?: number) => Promise<string[]>`               | Prefix suggestions from search history. |
| `searchHistory(limit?)`   | `(limit?: number) => Promise<SearchHistoryEntry[]>`                   | Recent search history.                  |

### Crawl and extract

| Member                   | Signature                                                                                           | Description                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `crawl(options)`         | `(options: CrawlOptions & { index?: boolean }) => Promise<CrawlReport>`                             | Run a crawl and return the report.                             |
| `startCrawl(options)`    | `(options: CrawlOptions & { index?: boolean }) => CrawlJob`                                         | Start a crawl you can pause/resume/cancel. Local runtime only. |
| `extract(url, options?)` | `(url: string, options?: { render?: boolean; signal?: AbortSignal }) => Promise<ExtractedDocument>` | Fetch and extract a URL.                                       |

### Agent and MCP

| Member             | Signature                                             | Description                                                                           |
| ------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `agentEngine()`    | `() => AgentEngine`                                   | The in-process agent engine (planner, task state, resume, audit). Local runtime only. |
| `tools()`          | `() => AgentTool[]`                                   | The registered agent tools.                                                           |
| `mcp()`            | `() => McpServer`                                     | An MCP server exposing the tools, resources and prompts. Local runtime only.          |
| `call(name, args)` | `(name: string, args: object) => Promise<ToolOutput>` | Call an agent tool by name.                                                           |
| `listTools()`      | `() => AgentTool[]`                                   | List agent tools (remote-capable).                                                    |

### Workflows

| Member      | Signature        | Description                               |
| ----------- | ---------------- | ----------------------------------------- |
| `workflows` | `WorkflowEngine` | Validate, run, list and resume workflows. |

## `BashirPage`

A `BashirPage` is a single browser tab. It is the object you interact with most.

### Navigation and content

| Method                                                   | Signature                                                                | Description                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `goto(url, policy?)`                                     | `(url: string, policy?: NavigationPolicy) => Promise<NavigationResult>`  | Navigate; returns status, redirects and timing.                         |
| `reload(policy?)` / `back(policy?)` / `forward(policy?)` | `(policy?) => Promise<NavigationResult \| null>`                         | History navigation.                                                     |
| `url()`                                                  | `() => string`                                                           | Current URL.                                                            |
| `title()`                                                | `() => Promise<string>`                                                  | Page title.                                                             |
| `content()`                                              | `() => Promise<string>`                                                  | Full HTML of the document.                                              |
| `setContent(html, options?)`                             | `(html: string, options?) => Promise<void>`                              | Replace the document (useful for tests).                                |
| `extract(options)`                                       | `(options?: ExtractPageOptions) => Promise<string \| ExtractedDocument>` | Extract content (see [Extraction](extraction.md)).                      |
| `inspect(options?)`                                      | `(options?: { limit?; includeHidden? }) => Promise<PageInspection>`      | Structured summary of interactive elements, headings, landmarks, forms. |

### Locators and element actions

`locator(selector)` returns a `BashirLocator` for strict, auto-waiting, composable element actions.
Page-level shortcuts (`page.click(selector)`, `page.fill(selector, value)`, etc.) wrap the locator.

| Method                                                                                                                     | Description                                                   |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `locator(selector, options?)`                                                                                              | A `BashirLocator` (CSS, `xpath=`, `text=`, `by.*` selectors). |
| `getByRole` / `getByText` / `getByLabel` / `getByPlaceholder` / `getByAltText` / `getByTitle` / `getByTestId` / `getByRef` | Accessible-name targeting helpers.                            |
| `frameLocator(selector)` / `frame(match)` / `frames()` / `mainFrame()`                                                     | Iframe access.                                                |
| `click(selector, options?)`                                                                                                | Click an element.                                             |
| `fill(selector, value, options?)`                                                                                          | Fill an input (clears first, verifies the value).             |
| `type(selector, text, options?)`                                                                                           | Type text key-by-key.                                         |
| `press(selector, key, options?)`                                                                                           | Press a key on an element.                                    |
| `check(selector, options?)` / `uncheck(selector, options?)`                                                                | Toggle checkboxes/radios.                                     |
| `select(selector, values, options?)`                                                                                       | Select options in a `<select>` or combobox.                   |
| `waitFor(selector\|options)` / `waitForSelector` / `waitForLoadState`                                                      | Waits.                                                        |
| `isVisible` / `isHidden` / `isEnabled` / `isEditable` / `isChecked` / `count`                                              | State queries.                                                |
| `inputValue(selector)` / `innerText` / `innerHTML` / `getAttribute` / `textContent` / `allTextContents`                    | Read values and content.                                      |

### Smart and visual inspection

| Method                                                                          | Description                                           |
| ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `page.smart.find` / `findAll` / `diagnose`                                      | Locate elements by accessible-name description.       |
| `page.smart.click` / `fill` / `type` / `press` / `select` / `check` / `uncheck` | Smart actions with self-healing and ambiguity errors. |
| `page.smart.inspect` / `inspectForms` / `inspectForm` / `fillForm`              | Form inspection and filling by label.                 |
| `page.visual.inspectLayout` / `getVisibleElements` / `getBoundingBox`           | Visual inspection.                                    |

### Artifacts, dialogs and popups

| Method                                               | Description                                   |
| ---------------------------------------------------- | --------------------------------------------- |
| `screenshot(options?)`                               | Capture a screenshot (viewport or full page). |
| `pdf(options?)`                                      | Generate a PDF (Chromium only).               |
| `waitForDownload(trigger)` / `waitForPopup(trigger)` | Wait for a download or popup.                 |
| `dialog(handler)` / dialog event handling            | Alert, confirm and prompt handlers.           |
| `evaluate(fn, arg?)`                                 | Run a function in the page.                   |
| `close()`                                            | Close the tab.                                |

## `BashirBrowser` and `BashirContext`

- **`BashirBrowser`** — `newContext(options?)`, `newPage()`, `close()`, plus performance tracing
  (`startPerformanceTrace` / `stopPerformanceTrace`). Obtained from `bw.browser.launch()`.
- **`BashirContext`** — an isolated browser context (separate cookies, storage, cache). Key methods:
  `newPage()`, `close()`, `cookies()`, `addCookies()`, `clearCookies()`, `storageState()`,
  `saveStorageState()`, `setStorageState()`, `setHTTPCredentials()`, `setGeolocation()`,
  `setOffline()`, `setExtraHTTPHeaders()`, `grantPermissions()`, `clearPermissions()`, `mock()`,
  `routeFromHAR()`, `exposeFunction()`, `request()`.

## Search API

`bw.search(query, options?)` accepts a `SearchOptions`:

| Option                       | Type                                         | Description                                      |
| ---------------------------- | -------------------------------------------- | ------------------------------------------------ |
| `mode`                       | `'local' \| 'sources' \| 'hybrid' \| 'live'` | Search mode (default from config).               |
| `limit`                      | `number`                                     | Max results (1–100).                             |
| `page`                       | `number`                                     | Result page.                                     |
| `domains` / `excludeDomains` | `string[]`                                   | Restrict/exclude domains.                        |
| `language`                   | `string`                                     | Language filter.                                 |
| `timeRange`                  | `'day' \| 'week' \| 'month' \| 'year'`       | Time filter.                                     |
| `sources`                    | `string[]`                                   | Restrict to configured source names.             |
| `cache`                      | `boolean`                                    | Use the result cache.                            |
| `liveFetch`                  | `number`                                     | Live mode: how many top results to fetch/verify. |
| `indexLive`                  | `boolean`                                    | Live mode: add fetched pages to the local index. |
| `perDomainLimit`             | `number`                                     | Max results per domain.                          |
| `signal`                     | `AbortSignal`                                | Cancel.                                          |

Returns a `SearchResponse` with `query`, `mode`, `results`, `providers`, `total`, `cached`,
`generatedAt` and `durationMs`.

## Crawl API

See [Crawling](crawling.md) for the full `CrawlOptions`, `CrawlReport` and `CrawlJob` reference.

## Workflow API

See [Workflows](workflows.md) for `WorkflowDefinition`, step types and the run/resume lifecycle.

## Errors

BashirWeb throws typed errors, all subclasses of `BashirWebError`:

- `ValidationError` — bad arguments or config.
- `SecurityError` — a policy/egress/access-control violation.
- `InteractionError` — an element action failed (not found, not interactable, ambiguous).
- `ElementNotFoundError` / `AmbiguousElementError` — locator resolution failures.
- `ConfigurationError` — invalid or missing configuration.
- `SearchError` — search-specific failures.
- `CancelledError` — an operation was cancelled via its `AbortSignal`.

Catch the base class to handle all BashirWeb errors, or catch specific subclasses:

```ts fragment
import { BashirWebError, InteractionError } from 'bashirweb';
try {
  await page.click('#missing');
} catch (e) {
  if (e instanceof InteractionError) console.log('element interaction failed:', e.message);
  else if (e instanceof BashirWebError) console.log('bashirweb error:', e.code);
}
```

## Type-only exports

The package re-exports the core types so you can import everything from `bashirweb`:

```ts
import type {
  BashirPage,
  BashirBrowser,
  BrowserSession,
  BashirLocator,
  ExtractedDocument,
  CrawlOptions,
  CrawlReport,
  CrawlJob,
  SearchOptions,
  SearchResponse,
  WorkflowDefinition,
  LoginOptions,
  LoginResult,
} from 'bashirweb';
```
