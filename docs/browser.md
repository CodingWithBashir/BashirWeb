# Browser automation

BashirWeb's public browser API is built on engine-neutral interfaces (`BrowserAdapter`, `BrowserContextAdapter`, `PageAdapter`, `LocatorAdapter`, `DownloadAdapter` …). Playwright is the shipped engine adapter. **Chromium, Firefox and WebKit are all covered:** the integration suites run against each engine in CI (`BASHIRWEB_BROWSER=firefox|webkit`). Two differences remain. Connecting to an existing browser (`bw.connect`) uses the Chrome DevTools Protocol, so it is Chromium-only. WebKit uses an egress proxy without per-launch credentials, because it doesn't answer the proxy's authentication challenge for `<a download>` downloads (see [security.md](security.md#network-policy-ssrf-protection)). Install engines with `bashirweb browser install firefox webkit --with-deps`.

## Browsers, contexts and pages

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();

// Shortcut: a page in a fresh isolated session on the shared browser.
const page = await bw.openPage('https://example.com');

// Explicit control.
const browser = await bw.browser.launch({ engine: 'chromium', headless: false });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const other = await context.newPage();
await other.goto('https://example.com/docs');

// Attach to a browser you started yourself (Chromium DevTools endpoint or a Playwright server).
const attached = await bw.connect('http://127.0.0.1:9222');
console.log(attached.version(), bw.browser.list().length);

await bw.shutdown(); // closes everything
```

Launched browsers send all traffic through BashirWeb's policy-enforcing egress proxy (see [security.md](security.md)). Browsers attached with `connect()` cannot be proxied, so their pages enforce the network policy by intercepting HTTP(S) requests and WebSockets instead. Each request is checked statically (scheme, blocked hosts, literal private IPs, metadata endpoints) and then **after resolving the hostname** (cached for 10 seconds per host), so names that resolve to private or metadata addresses are blocked too. Blocked requests are aborted, blocked WebSockets are closed with code 1008, and both are recorded with a `blockedReason` and emitted as `network:blocked`. The browser still performs its own DNS lookup, so a hostile DNS server could answer differently between the check and the connection (a rebinding race). Only launched browsers pin the checked address, so prefer them for untrusted workloads.

## Page API

Every interaction returns an `ActionResult`:

```ts fragment
interface ActionResult {
  success: boolean;
  action: string; // "click", "fill", ...
  target: string; // selector or description (sensitive values are never included)
  url: string;
  duration: number; // ms
  error: { code: string; message: string } | null;
  element?: { ref: string; role: string; name: string; selector: string };
  recovered?: boolean; // true when a self-healing locator was used
  details?: Record<string, unknown>;
}
```

Failures throw typed errors (`ElementNotFoundError`, `TimeoutError`, `NavigationError`, `SecurityError` …), so a returned result always has `success: true`.

| Group                | Methods                                                                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation           | `goto(url, policy?)`, `reload()`, `back()`, `forward()`, `setContent(html)`, `url()`, `title()`, `content()`                                                                                               |
| Selector interaction | `click`, `doubleClick`, `rightClick`, `hover`, `tap`, `focus`, `type`, `fill`, `select`, `check`, `uncheck`, `press(key, { selector? })`, `dragAndDrop(source, target)`, `uploadFile(selector, files)`     |
| Waiting              | `waitFor({ selector, state, text, url, networkIdle, loadState, time, timeout })` or `waitFor('css')`                                                                                                       |
| Reading              | `textContent(selector)`, `extract({ format })`, `inspect()`, `screenshot()`, `consoleMessages()`, `evaluate(fn, arg)`, plus the state reads in [Playwright feature coverage](#playwright-feature-coverage) |
| Tabs and frames      | `waitForPopup(trigger)`, `context.pages()`, `bringToFront()`, `frames()`, `frame(nameOrUrlPart)` (iframes; shadow DOM is pierced by selectors and the smart engine)                                        |
| Files                | `waitForDownload(trigger)`, `downloads.list()`, `uploadFile()` (only from `security.uploads.allowedDirs`)                                                                                                  |
| Dialogs              | `dialogs.history`, `dialogs.handleNext({ accept, promptText })`. Alerts are acknowledged; confirms and prompts are dismissed unless you say otherwise.                                                     |
| Sub-systems          | `smart`, `visual`, `network`, `navigation`                                                                                                                                                                 |

Selector methods accept CSS, Playwright selectors (`text=…`, `role=button[name="Save"]`, the `by.*` builders below) and XPath (strings starting with `//`).

### Navigation

`goto` returns a `NavigationResult` with the final URL, HTTP status, the redirect chain and timing. It waits for the load state and then, on single-page apps, for client-side rendering to settle. Policy options include `waitUntil`, `timeout`, `retries` (transient network errors only), `maxRedirects` and `failOnHttpError`. Redirects into forbidden destinations raise `SecurityError`, and the page is reset to `about:blank`.

### Network monitoring

```ts fragment
const summary = page.network.summary(); // counts by type/status, bytes, failures, blocked
const failed = page.network.list({ failedOnly: true });
await page.network.block({ resourceTypes: ['image', 'media'] });
```

Recorded URLs and headers are redacted. Tokens in query strings, `Authorization` and `Cookie` headers never reach logs or results.

## Playwright feature coverage

BashirWeb exposes Playwright's feature set through its own API, so every feature keeps the network policy, redaction, upload limits and approval rules described above. The groups below cover what was added on top of the basic page API. Every example runs in the integration suite (`tests/integration/playwright-features.test.ts`) against the local fixture site, on all three engines.

### Selector builder (`by`)

`by.*` builds Playwright's user-facing locators (`getByRole`, `getByLabel` …) as selector strings. That means they work in **every** selector-taking method, locally and remotely.

```ts fragment
import { by } from 'bashirweb';

await page.click(by.role('button', { name: 'Save', exact: true }));
await page.fill(by.label('Email address'), 'ada@example.com');
await page.check(by.role('checkbox', { name: /terms/i }));
const price = await page.innerText(by.within('#cart', by.testId('total')));
await page.click(by.filter('li', { hasText: 'Beta', has: 'button' }));
await page.click(by.nth(by.role('link'), 2)); // also by.first / by.last / by.or / by.and
```

Available builders: `role` (with `name`, `exact`, `checked`, `disabled`, `expanded`, `includeHidden`, `level`, `pressed`, `selected`), `text`, `label`, `placeholder`, `altText`, `title`, `testId(id, attribute?)`, `ref`, `within`, `filter` (`hasText`, `hasNotText`, `has`, `hasNot`, `visible`), `or`, `and`, `nth`, `first` and `last`. Strings match case-insensitively as substrings unless `exact: true`; RegExps are supported too. The output is byte-for-byte what Playwright generates (pinned by `tests/unit/playwright-parity.test.ts`).

### Locators, frames and strict mode

`page.locator(selector, { hasText?, has? … })` and `page.getByRole/getByText/getByLabel/getByPlaceholder/getByAltText/getByTitle/getByTestId` return a **`BashirLocator`**: a lazy, re-resolving description of elements with Playwright's semantics. Locators chain (`locator`, `getBy*`, `filter({ hasText, hasNotText, has, hasNot, visible })`, `and`, `or`, `first`, `last`, `nth`, `all`) and are **strict**: actions and single-element reads throw `AmbiguousElementError` when several elements match and wait (auto-wait) until the element is attached, visible, stable and enabled as the action requires. Failures surface as BashirWeb errors (`ElementNotFoundError`, `TimeoutError`, `AmbiguousElementError`).

```ts fragment
const cards = page.locator('.card');
await cards.filter({ hasText: 'Carrot' }).getByRole('button', { name: 'Add to list' }).click();
await cards
  .filter({ has: page.locator('.badge') })
  .first()
  .hover();
const names = await page.getByRole('heading', { level: 2 }).allTextContents();
await page.getByPlaceholder('Search').pressSequentially('kiwi');
await page.locator('h2').and(page.getByText('Apple')).waitFor({ state: 'visible' });
const inner = page.frameLocator('iframe[name="checkout"]'); // or page.locator('iframe').contentFrame()
await inner.getByLabel('Card number').fill('4242 4242 4242 4242');
```

Locator actions: `click`, `dblclick`, `hover`, `tap`, `focus`, `blur`, `fill`, `clear`, `type`, `pressSequentially`, `press`, `check`, `uncheck`, `setChecked`, `selectOption`, `selectText`, `setInputFiles` (limited to `security.uploads.allowedDirs`), `dragTo`, `dispatchEvent`, `drop`, `scrollIntoViewIfNeeded`, `highlight`. Queries: `count`, `textContent`, `innerText`, `innerHTML`, `inputValue`, `getAttribute`, `allTextContents`, `allInnerTexts`, `boundingBox`, `screenshot`, `ariaSnapshot`, `isVisible`, `isHidden`, `isEnabled`, `isDisabled`, `isEditable`, `isChecked`, `waitFor`.

**Approval.** Local locators are opt-in guarded, like `page.click()`: pass `{ guardConsequential: true }` per action, or set `security.approval.guardSelectors: true` to guard every locator click/press/check. Guarded actions on consequential elements (purchase, delete, send …; Enter in a form whose submit is consequential) throw `ApprovalRequiredError` unless approved. Remote and agent actions are always guarded.

**Test ids.** `getByTestId` uses `browser.testIdAttribute` (default `data-testid`); `setTestIdAttribute('data-qa')` changes the process-wide default like Playwright's `selectors.setTestIdAttribute`.

**Frames.** `page.mainFrame()`, `page.frames()` and `page.frame(nameOrUrlOrSelector)` return `BashirFrame`s with `name`, `url`, `parentFrame`, `childFrames`, `isDetached`, `title`, `content`, `locator`, `getBy*`, `frameLocator`, `waitForLoadState` and (local only) `evaluate`. Frame locators share the page's approval guard.

### Events

Pages, contexts and browsers emit typed events. `on` returns an unsubscribe function; `once`, `off` and `waitForEvent(event, { predicate?, timeout? })` work as in Playwright. Listener errors are logged and never break automation.

| Object    | Events                                                                                                                                                                                                                                    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page`    | `request`, `response`, `requestfailed`, `requestfinished`, `console`, `pageerror`, `dialog`, `download`, `popup`, `framenavigated`, `frameattached`, `framedetached`, `load`, `domcontentloaded`, `close`, `crash`, `websocket`, `worker` |
| `context` | `page` (new tabs and popups), `close`                                                                                                                                                                                                     |
| `browser` | `context`, `disconnected`                                                                                                                                                                                                                 |

Payloads are BashirWeb objects (`BashirPage`, `BashirFrame`, download records with redacted URLs), never raw Playwright objects. **Dialogs:** with a `dialog` listener attached, the listener decides (`await dialog.accept(text?)` / `dialog.dismiss()`); a dialog nobody handles falls back to the safe default (accept alerts, dismiss confirm/prompt) instead of hanging the page. `page.dialogs.handleNext()` still works without listeners.

```ts fragment
page.on('console', (m) => console.log(m.type, m.text));
const popup = page.waitForEvent('popup');
await page.getByRole('link', { name: 'Open report' }).click();
const report = await popup;
await report.waitForLoadState();
page.once('dialog', (d) => d.accept());
const download = page.waitForEvent('download');
await page.getByText('Export CSV').click();
const file = await download;
await page.downloads.saveAs(file.id, 'out/export.csv'); // also page.downloads.delete(file.id)
```

**Input primitives.** `page.keyboard` (`press('Control+KeyA')`, `down`/`up`, `type`, `insertText`), `page.mouse` (`move`, `down`, `up`, `click`, `dblclick`, `wheel`) and `page.touchscreen.tap` act at the current focus or at viewport coordinates. They are raw input and are not approval-guarded; use locators or smart actions for guarded activation.

### Accessibility snapshots and refs

```ts fragment
import { by } from 'bashirweb';

const yaml = await page.ariaSnapshot(); // YAML tree of roles, names and states
const ai = await page.ariaSnapshot({ mode: 'ai' }); // adds [ref=e12] markers to nodes
const ref = /button "Checkout" \[ref=((?:f\d+)?e\d+)\]/.exec(ai)?.[1];
if (ref) await page.click(by.ref(ref)); // selector "aria-ref=e12"
const part = await page.ariaSnapshot({ selector: 'nav', depth: 3 });
```

Refs belong to the latest AI-mode snapshot of a page. Agents get the same thing through the `browser_snapshot` tool (see [agents.md](agents.md)).

### Element state and extra actions

State reads never wait: a missing element is "not visible" and throws `ElementNotFoundError` for the other checks. Several matches raise `AmbiguousElementError` unless you pass `{ index }`.

| Group     | Methods                                                                                                                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| State     | `count`, `isVisible`, `isHidden`, `isEnabled`, `isDisabled`, `isEditable`, `isChecked`, `inputValue`, `innerText`, `innerHTML`, `getAttribute`, `allTextContents`, `allInnerTexts`        |
| Actions   | `clear`, `setChecked(selector, checked)`, `selectText`, `blur`, `dispatchEvent(selector, type, init?)`, `highlight` (debugging)                                                           |
| Files     | `chooseFiles(trigger, files)` (native file chooser) and `dropFiles(selector, { files?, data? })` (drop zones). Both are limited to `security.uploads.allowedDirs`, like `uploadFile`      |
| Overlays  | `addLocatorHandler(selector, handler, { times?, noWaitAfter? })` / `removeLocatorHandler`: your handler runs whenever the overlay (cookie banner, newsletter modal) would block an action |
| Waiting   | `waitForFunction(fn, arg?, { timeout?, polling? })`, `waitForRequest(match)`, `waitForResponse(match, { status? })` (the response body can be read with `body()`, `text()` or `json()`)   |
| Emulation | `emulateMedia({ media, colorScheme, reducedMotion, forcedColors, contrast })`, `setViewport`, `viewport()`, `setExtraHTTPHeaders`, `clock` (fake timers)                                  |
| Scripts   | `addInitScript(fnOrSource, arg?)`, `exposeFunction(name, fn)`, `addScriptTag`, `addStyleTag`                                                                                              |
| Output    | `pdf()` (Chromium), `screenshot({ mask, maskColor, caret, scale, style, omitBackground, animations })`, `video()`, `startScreencast` / `stopScreencast`, `coverage` (Chromium)            |
| Misc      | `workers()`, `requestGC()`, `pause()` (opens the Playwright Inspector; headed mode only)                                                                                                  |

```ts fragment
import { by } from 'bashirweb';

await page.addLocatorHandler(by.role('dialog', { name: 'Newsletter' }), async (p) => {
  await p.click(by.role('button', { name: 'No thanks' }));
});
await page.clock.install({ time: new Date('2030-01-01T00:00:00Z') });
await page.clock.fastForward('05:00'); // timers due within five minutes fire
await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
const [response] = await Promise.all([page.waitForResponse('**/api/cart'), page.click('#add')]);
console.log(response.status, await response.json());
await page.exposeFunction('sha1', async (text: string) => (await import('node:crypto')).createHash('sha1').update(text).digest('hex'));
const pdf = await page.pdf({ path: 'out/page.pdf', format: 'A4', printBackground: true });
console.log(pdf.bytes);
```

### Request mocking

`page.mock(match, handlerOrResponse, { times? })` (also `page.network.mock`) answers matching requests without touching the network. `match` is a glob (`**/api/*`), an exact URL, a RegExp or a predicate. A handler returns `{ fulfill }`, `{ abort }`, `{ continue: { headers?, method?, postData? } }` or `undefined` to pass the request on to older mocks and then the network. Newer mocks take precedence. `continue` can never change the URL. The network policy and block rules run **before** mocks, so a mock can't make a blocked destination reachable. Mocked responses are marked `mocked: true` in `network.list()`.

```ts fragment
const unmock = await page.mock('**/api/items', { json: [{ id: 1, name: 'Fixture item' }] });
await page.mock(/\/api\/slow$/, () => ({ abort: 'timedout' }), { times: 1 });
await page.mock('**/api/**', (req) => (req.method === 'POST' ? { continue: { headers: { 'x-test': '1' } } } : undefined));
await page.mockWebSocket('wss://live.example.com/feed', (ws) => ws.onMessage((m) => ws.send(`echo:${String(m)}`)));
await unmock();
console.log(page.network.webSockets()); // sockets opened by the page, frame counts and bytes (payloads are not stored)
```

**Context mocks, `request.fetch()` and `unmock`.** `context.mock(match, handler)` applies to every page of the context, including popups and pages opened later; page mocks take precedence over context mocks (Playwright's `context.route`). Inside a handler, `request.fetch(overrides?)` performs the request for real through the policy-checked API client (sharing the context's cookies) so you can patch the response and return `{ fulfill: { response, json? | body? , headers? } }` (Playwright's `route.fetch` + `route.fulfill({ response })`). `page.unmock(match, handler?)` / `context.unmock(match, handler?)` remove mocks registered for `match`, optionally only those with that handler. A handler that throws fails the request (`abort`) rather than hanging it.

```ts fragment
await page.context.mock('**/api/flags', { json: { newCheckout: true } });
await page.mock('**/api/cart', async (request) => {
  const res = await request.fetch();
  const cart = res.json<{ items: unknown[] }>();
  return { fulfill: { response: res, json: { ...cart, items: cart.items.slice(0, 1) } } };
});
await page.context.unmock('**/api/flags');
```

### Contexts: permissions, geolocation, offline, storage, tracing and HAR

```ts fragment
const browser = await bw.browser.launch();
const context = await browser.newContext({
  device: bw.browser.device('iPhone 13'), // viewport, user agent, touch, scale factor
  locale: 'rw-RW',
  timezoneId: 'Africa/Kigali',
  geolocation: { latitude: -2.6, longitude: 29.74 },
  permissions: ['geolocation'],
  colorScheme: 'dark',
  recordVideo: { dir: 'out/videos' },
});
await context.setOffline(true);
await context.setOffline(false);
await context.setExtraHTTPHeaders({ 'x-run': 'nightly' });
await context.setStorageState('auth/state.json'); // or a storage-state object
await context.addInitScript(() => localStorage.setItem('tour-dismissed', '1'));

await context.tracing.start({ title: 'checkout' }); // screenshots + DOM snapshots by default
const harFile = await context.har.start({ urlFilter: '**/api/**' });
const tab = await context.newPage();
await tab.goto('https://shop.example.com');
const traceFile = await context.tracing.stop(); // open with: npx playwright show-trace <file>
await context.har.stop();
console.log(traceFile, harFile);

const offline = await browser.newContext();
await offline.routeFromHAR(harFile, { url: '**/api/**' }); // misses are aborted unless notFound: 'fallback'
```

Other context options pass straight through: `reducedMotion`, `forcedColors`, `contrast`, `screen`, `httpCredentials` (set `origin` so credentials go to one site only), `serviceWorkers: 'block'`, `bypassCSP`, `offline`, `extraHTTPHeaders`, `javaScriptEnabled`, `hasTouch` and `isMobile`. Firefox doesn't support `isMobile`, so mobile device descriptors are rejected there. Traces, HAR files and videos default to `<dataDir>/artifacts/{traces,har,videos}`. They contain page content, headers and bodies, so treat them as secrets.

### Web storage, IndexedDB and WebAuthn

`page.localStorage` and `page.sessionStorage` read and write storage of the page's current origin without running your own script, so they also work with `security.codeExecution: false`. `storageState({ indexedDB: true })` includes IndexedDB databases (records are serialized, so blobs and class instances are not preserved). `newContext({ storageState })` and `setStorageState()` restore them.

```ts fragment
await page.localStorage.setItem('tour-dismissed', '1');
const items = await page.localStorage.items(); // [{ name, value }]
await page.sessionStorage.clear();

const state = await page.context.storageState({ indexedDB: true });
await page.context.saveStorageState('auth/state.json', { indexedDB: true }); // written with mode 0600
const browser = await bw.browser.launch();
const restored = await browser.newContext({ storageState: state });
```

`context.credentials` is a virtual WebAuthn authenticator: seed passkeys for a relying party, then pages calling `navigator.credentials.get()` / `create()` are answered without hardware or OS prompts. Credentials include the private key, so treat them as secrets (local API only).

```ts fragment
const ctx = page.context;
await ctx.credentials.install();
const passkey = await ctx.credentials.create('example.com'); // { id, rpId, userHandle, privateKey, signCount }
const all = await ctx.credentials.get({ rpId: 'example.com' });
await ctx.credentials.delete(passkey.id);
console.log(all.length);
```

### Service workers

`context.serviceWorkers()` lists running service workers (URLs redacted) and `context.on('serviceworker', ({ url }) => …)` / `context.waitForEvent('serviceworker')` report new ones. Both are Chromium only; Firefox and WebKit return an empty list and never emit the event. Requests a service worker answers from its own cache never reach request interception, so on a browser attached with `bw.connect()` (where the network policy is enforced by interception, not the egress proxy) service workers are always blocked and `newContext({ serviceWorkers: 'allow' })` throws `SecurityError`. Launched browsers are behind the egress proxy, so their service-worker traffic is still policy-checked.

### Artifacts

Every file BashirWeb writes (downloads, screenshots, traces, HAR, videos, PDFs, coverage, storage-state files, performance traces) goes through one artifact manager:

- **Path confinement:** caller-supplied `path` options are checked against `security.outputs.allowedDirs` after resolving `..` and symlinked ancestors. The data directory is always allowed; an empty list means no restriction locally. The hosted server always confines outputs to the data directory.
- **Retention and quotas:** `artifacts.maxAgeHours`, `artifacts.maxTotalBytes` and `artifacts.maxFiles` (all off by default). With any limit set, BashirWeb prunes at startup and after each artifact it writes, oldest first. Files younger than a minute are never pruned.
- **Inventory:** `bw.artifacts` (also `bashirweb artifacts …` in the CLI). Only files inside the data directory are listed or deleted, and symlinks are skipped.

```ts fragment
const shot = await page.screenshot({ path: 'out/home.png' }); // SecurityError if out/ is not allowed
const traces = bw.artifacts.list({ kind: 'traces' }); // [{ id: 'traces/…', path, bytes, modifiedAt, … }]
const { files, bytes, byKind } = bw.artifacts.stats();
const { deleted, freedBytes } = await bw.artifacts.prune();
bw.artifacts.delete('screenshots/old.png');
bw.events.on('artifact:deleted', ({ id, reason }) => console.log(id, reason)); // reason: age | quota | manual
console.log(shot.path, traces.length, files, bytes, byKind.pdf, deleted, freedBytes);
```

### Code execution gate

APIs that run caller-supplied code in the page are `page.evaluate`, `page.addInitScript`, `page.addScriptTag`, `page.exposeFunction`, `page.waitForFunction`, `locator.evaluate`/`evaluateAll`, `frame.evaluate`, `context.addInitScript` and `context.exposeFunction`. Set `security.codeExecution: false` to make them throw `SecurityError`, for example when BashirWeb runs inside an agent host that must not execute model-written scripts. BashirWeb's own features (smart actions, extraction, inspection, web storage) don't depend on them and keep working. The hosted server never offers them, whatever the configuration.

### Browsers: persistent profiles, devices and performance traces

```ts fragment
const { browser, context } = await bw.browser.launchPersistent('profiles/research', { headless: true });
const tab = await context.newPage(); // one context per persistent browser; storage survives restarts
await tab.goto('https://example.com');
await browser.close();

console.log(
  bw.browser
    .devices()
    .map((d) => d.name)
    .slice(0, 5),
);

const chromium = await bw.browser.launch({ engine: 'chromium' });
const traced = await chromium.newPage();
await chromium.startPerformanceTrace({ page: traced, screenshots: true });
await traced.goto('https://example.com');
const perf = await chromium.stopPerformanceTrace(); // Chrome trace-event JSON for DevTools → Performance
console.log(perf.path);
```

Persistent profiles go through the same egress proxy as normal launches. The profile directory is created with mode `0700`; prefer `storageState` for portable, scoped logins.

### API requests

`bw.browser.newApiRequest()` returns an HTTP client that shares nothing with pages. Use it for REST calls, file fetches or seeding test data. Every request **and every redirect hop** is checked against the network policy, including DNS resolution, and traffic goes through the egress proxy. Redirects are followed by BashirWeb itself (up to `network.maxRedirects`, or `maxRedirects` per call). `303` (and `301`/`302` after a POST) switch to `GET` and drop the body. `Authorization`, `Cookie` and `Proxy-Authorization` are removed when a redirect leaves the original origin. Responses are limited to 50 MB by default (`maxBytes`). Cookies set by responses are kept for the client's lifetime.

```ts fragment
const api = await bw.browser.newApiRequest({ extraHTTPHeaders: { accept: 'application/json' } });
try {
  const r = await api.get('https://api.example.com/items', { params: { page: 2 } });
  if (r.ok) console.log(r.json<Array<{ id: number }>>().length, r.redirectChain);
  await api.post('https://api.example.com/items', { json: { name: 'new' }, headers: { authorization: 'Bearer …' } });
  await api.put('https://api.example.com/form', { form: { q: 'wind' } });
} finally {
  await api.dispose();
}
```

**Context-shared API requests.** `await context.request()` (or `await page.request()`) returns an `ApiRequest` that shares the context's cookie jar, like Playwright's `context.request`: page cookies are sent, and `Set-Cookie` responses become visible to pages. The policy, egress proxy and redirect rules above still apply. Set-Cookie lines a browser would reject (a `Domain` the host doesn't match, `Secure` over plain HTTP) are dropped. `context.cookies(urls?)`, `addCookies`, `clearCookies({ name?, domain?, path? })` and `setHTTPCredentials({ username, password, origin? } | null)` manage the jar and HTTP Basic auth. Standalone clients also have `cookies()`, `addCookies()` and `clearCookies(filter?)`.

```ts fragment
const api = await page.request();
await api.post('https://shop.example.com/api/login', { json: { user: 'ada', password: process.env.SHOP_PASSWORD } });
await page.reload(); // the session cookie from the API login is now in the browser
await page.context.clearCookies({ name: 'session' });
await page.context.setHTTPCredentials({ username: 'ada', password: 'secret', origin: 'https://intranet.example.com' });
```

### Not exposed

- **Raw Playwright objects** (`Page`, `Locator`, `CDPSession`, `Route`): they would bypass policy enforcement and redaction. Engine-level access stays behind `BrowserEngineAdapter`, so a custom adapter can still use them.
- **`page.route` with arbitrary URL rewriting:** mocks can change headers, method and body, but never the URL (the policy approved the original).
- **Remote code execution:** `evaluate`, `addInitScript`, `exposeFunction`, `addScriptTag`/`addStyleTag`, function-based mocks, HAR/trace/video files and persistent profiles are **local API only**. The hosted server never runs caller-supplied code or touches caller-supplied paths. See [server.md](server.md#local-only-features).
- **`selectors.register` (custom selector engines) and Android/Electron automation** are not implemented.

## Smart interaction

`page.smart` locates elements the way a person describes them: role, accessible name, label, placeholder, visible text, `title`/`alt`, test ids and nearby text. Ranking is deterministic and explainable. **No AI is involved.**

```ts fragment
await page.smart.fill('Email address', 'amina@example.com');
await page.smart.fill('Password', process.env.APP_PASSWORD ?? '', { sensitive: true }); // value never logged
await page.smart.select('Country', 'Rwanda'); // matches option labels or values
await page.smart.check('Remember me');
await page.smart.click('Sign in button'); // "button" becomes a role hint
await page.smart.click({ text: 'Save', role: 'button', within: 'Profile' });
```

### Targets

A target is a string or an object:

| Form                                                      | Meaning                                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `'Sign in'`                                               | Any element whose name or label matches                                                                       |
| `'Sign in button'`, `'the "Next" link'`, `'button: Save'` | Role hints parsed from the description                                                                        |
| `{ text, role }`                                          | Explicit role                                                                                                 |
| `{ text, exact: true }`                                   | Exact (normalized) text match only                                                                            |
| `{ text, within: 'Login form' }`                          | Only inside a landmark, section, form or container with that name                                             |
| `{ text, near: 'Report B' }`                              | Prefer the element closest to that visible text: same list item, table row or card first, then pixel distance |
| `{ text, index: 1 }`                                      | Explicitly choose among equally good matches                                                                  |

### Ambiguity and not-found

When several elements match equally well, BashirWeb throws `AmbiguousElementError`. Its `details.candidates` lists each candidate's role, name, landmark, visibility and selector. It never picks one at random. If nothing matches, `ElementNotFoundError` includes near misses. `smart.diagnose(target)` returns the full ranking with reasons, without acting.

```ts fragment
import { AmbiguousElementError } from 'bashirweb';

try {
  await page.smart.click('Delete');
} catch (e) {
  if (e instanceof AmbiguousElementError) console.table(e.details['candidates']);
}
const el = await page.smart.find({ text: 'Delete', near: 'Report B' });
console.log(el.selector, el.reasons);
```

### Forms

```ts fragment
const forms = await page.smart.inspectForms(); // every form with fields, labels, types, required flags
const login = await page.smart.inspectForm('login'); // by id, name, heading or index
// Password and card values are masked in inspection output.

const plan = await page.smart.fillForm({ 'Full name': 'Amina', Country: 'Rwanda', Plan: 'Pro' }, { form: 'profile', dryRun: true });
console.log(plan.mapping); // which field each key maps to, with confidence
await page.smart.fillForm({ 'Full name': 'Amina', Country: 'Rwanda' }, { form: 'profile' });
```

`fillForm` never submits unless you pass `submit: true`. Submission itself goes through approval when the form is classified as consequential.

### Consequential actions and approval

Before acting, the target's text is classified into the categories purchase, financial, account-deletion, destructive, messaging, publishing, form-submission and authentication-change. A consequential action requires approval:

- `security.approval.mode: 'deny'` (default): throws `ApprovalRequiredError`.
- `'prompt'`: your `approvalHandler(request)` decides (a CLI prompt, a chat confirmation, a dashboard button …).
- `'allow'`: everything is permitted. Not recommended outside controlled tests.

`bw.local.approvals.grant('purchase', 1)` pre-approves a single action. Consequential actions are never retried automatically, and self-healing needs `recovery.consequentialMinConfidence` (0.95) to act on a changed element.

### Self-healing locators

When an element found earlier disappears (changed id, restructured DOM), the recovery engine compares fingerprints of current candidates (role, name, label, attributes, position, container) with the remembered one. It acts only above `recovery.minConfidence`, sets `recovered: true` on the result and emits `locator:recovered`. Below the threshold it fails rather than guessing.

## Visual inspection

```ts fragment
import { annotateScreenshot, compareScreenshots } from 'bashirweb';

const shot = await page.screenshot({ fullPage: true }); // real PNG/JPEG bytes + dimensions
const layout = await page.visual.inspectLayout(); // viewport, regions (header, nav, main, footer…)
const els = await page.visual.getVisibleElements({ interactiveOnly: true });
const box = await page.visual.getBoundingBox('#checkout'); // viewport, page and screenshot coordinates
const annotated = annotateScreenshot(
  shot.buffer,
  els.map((e) => ({ box: e.screenshotBox })),
);
await page.smart.click('Show details');
const after = await page.screenshot({ fullPage: true });
const diff = compareScreenshots(shot.buffer, after.buffer, { threshold: 0.1 }); // diffPixels, diffRatio, changedRegion, diffImage
```

No computer-vision model is needed. To add one, assign any object with `analyze(image, prompt)` to `page.visual.vision`. For example, `bw.ai.asVisionAdapter()` uses a local multimodal model (see [agents.md](agents.md#optional-local-models)).

## Sessions

```ts fragment
const s = await bw.local.sessions.create({ name: 'alice', ttl: 3_600_000 });
const p = await s.newPage();
// ... log in ...
await bw.local.sessions.save(s.id); // cookies + localStorage to disk (0600), if sessions.persist
await bw.local.sessions.destroy(s.id);
const again = await bw.local.sessions.restore(s.id); // new isolated context with the saved state
```

Sessions never share cookies or storage. They expire after `ttl` or `idleTimeout` (`session:expired` event), and hosted sessions are scoped to their token.

## Events

Subscribe with `bw.events.on(name, handler)`. Each subscription returns an unsubscribe function. Events: `browser:launched`, `browser:closed`, `page:created`, `page:closed`, `navigation:started`, `navigation:completed`, `navigation:failed`, `element:found`, `element:clicked`, `element:filled`, `interaction:failed`, `locator:recovered`, `network:request`, `network:response`, `network:blocked` (a request or WebSocket denied by the network policy: `{ pageId, url, reason }`), `download:started`, `download:completed`, `workflow:started`, `workflow:completed`, `workflow:failed`, `session:created`, `session:expired`, `session:destroyed`, `crawler:started`, `crawler:progress`, `crawler:completed`, `artifact:created` (`{ kind, id }`, a file BashirWeb wrote under the data directory), `artifact:deleted` (`{ id, reason }`).

## Errors

All errors extend `BashirWebError` with `code`, `retryable`, redacted `details` and an optional `hint`. Codes: `BROWSER_LAUNCH`, `BROWSER_CONNECTION`, `NAVIGATION`, `ELEMENT_NOT_FOUND`, `AMBIGUOUS_ELEMENT`, `INTERACTION`, `TIMEOUT`, `SEARCH`, `CRAWL`, `EXTRACTION`, `SESSION`, `WORKFLOW`, `SECURITY`, `APPROVAL_REQUIRED`, `CONFIGURATION`, `RUNTIME`, `CANCELLED`, `VALIDATION`. `serializeError(e)` produces the JSON shape used by the HTTP API and agent tools.
