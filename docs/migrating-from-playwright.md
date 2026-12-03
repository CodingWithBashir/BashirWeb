# Migrating from Playwright

BashirWeb runs on Playwright and follows its API closely, but every browser call goes through BashirWeb's policy layer (SSRF/egress checks, upload limits, redaction and approval rules). This guide maps Playwright code to BashirWeb and explains where behaviour deliberately differs. The full member-by-member status (647 Playwright 1.65 members and events) is in [AUDIT_REPORT.md](../AUDIT_REPORT.md#8-compatibility-matrix), generated from `playwright-compat/api-map.json`.

## Launching and pages

```ts nocheck
// Playwright
import { chromium } from 'playwright';
const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
await page.goto('https://example.com');

// BashirWeb
import { BashirWeb } from 'bashirweb';
const bw = new BashirWeb({ config: { browser: { engine: 'chromium' } } });
await bw.initialize();
const page2 = await bw.openPage('https://example.com'); // shared browser + new context
// or explicitly:
const browser2 = await bw.browser.launch();
const context2 = await browser2.newContext();
const page3 = await context2.newPage();
await page3.goto('https://example.com');
```

`goto` checks the URL against the network policy (private networks, metadata endpoints, blocked hosts) before navigating, and every subsequent request goes through the egress proxy.

## Locators

Locators work the same way and are strict:

| Playwright                                         | BashirWeb                                                    |
| -------------------------------------------------- | ------------------------------------------------------------ |
| `page.locator('.card', { hasText: 'Pear' })`       | same                                                         |
| `page.getByRole('button', { name: 'Save' })`       | same (also `by.role(...)` as a selector string)              |
| `locator.filter({ has, hasNot, hasText })`         | same                                                         |
| `locator.and(other)`, `locator.or(other)`          | same                                                         |
| `locator.first()`, `.last()`, `.nth(i)`, `.all()`  | same                                                         |
| `page.frameLocator('iframe').getByLabel('City')`   | same; also `locator.contentFrame()`                          |
| `selectors.setTestIdAttribute('data-qa')`          | `setTestIdAttribute('data-qa')` or `browser.testIdAttribute` |
| `locator.elementHandle()`, `page.$()`, `page.$$()` | not exposed (live handles bypass the policy layer)           |
| `locator.evaluate(fn)`                             | local API only                                               |

Locator actions throw BashirWeb errors: `AmbiguousElementError` (strict mode), `ElementNotFoundError` and `TimeoutError`, each carrying the selector.

**Approval.** By default local locator actions behave like Playwright. Set `security.approval.guardSelectors: true` (or pass `{ guardConsequential: true }`) to require approval before clicking consequential elements ("Delete account", "Place order") or pressing Enter in such forms. Remote, agent and workflow actions are always guarded.

## Events

```ts fragment
page.on('console', (msg) => console.log(msg.text)); // msg is { type, text, location }
page.on('dialog', (dialog) => dialog.accept());
const popupPromise = page.waitForEvent('popup');
const off = page.on('request', (r) => console.log(r.method, r.url));
off(); // on() returns an unsubscribe function; page.off(event, fn) also works
```

Differences:

- Payloads are plain data or BashirWeb objects (`BashirPage`, `BashirFrame`, download records), not live Playwright objects. `ConsoleMessage.args()` (JSHandles) is not available.
- An unhandled dialog is accepted (alert, beforeunload) or dismissed (confirm, prompt) instead of hanging the page.
- Download records are saved automatically after the download policy (size, blocked extensions) passed; use `page.downloads.saveAs(id, path)` and `page.downloads.delete(id)`.

## Network

| Playwright                                                           | BashirWeb                                                                        |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `page.route(url, route => route.fulfill({ json }))`                  | `page.mock(url, { json })` or a handler returning `{ fulfill: { json } }`        |
| `route.abort()` / `route.continue({ headers })`                      | `{ abort: true }` / `{ continue: { headers } }`                                  |
| `route.fallback()`                                                   | return `undefined`                                                               |
| `const res = await route.fetch(); route.fulfill({ response, json })` | `const res = await request.fetch(); return { fulfill: { response: res, json } }` |
| `context.route(...)`                                                 | `context.mock(...)` (page mocks take precedence)                                 |
| `page.unroute(url, handler)`                                         | `page.unmock(url, handler)` or the remover returned by `mock()`                  |
| `context.request.get(url)` / `page.request`                          | `(await context.request()).get(url)` / `await page.request()`                    |
| `request.newContext()`                                               | `bw.browser.newApiRequest()`                                                     |
| `route.continue({ url })`                                            | refused: the policy approved the original URL                                    |

The network policy and block rules always run before your mocks, so a mock can never make a blocked destination reachable. `request.fetch()` uses the same policy-checked client (every redirect hop is checked) and the context's cookies.

## Input, frames and the rest

- `page.keyboard`, `page.mouse` and `page.touchscreen` are the same primitives (raw input, not approval-guarded).
- `page.mainFrame()`, `page.frames()`, `frame.childFrames()`, `frame.parentFrame()` and the `frame.<action>(selector)` shorthands exist; frame navigation (`frame.goto`) does not — navigate the page.
- `page.goBack()` / `goForward()` are `page.back()` / `page.forward()` and return a navigation result (`url`, `status`, `ok`).
- `page.waitForLoadState()`, `waitForResponse()`, `waitForRequest()`, `waitForFunction()` work as in Playwright.
- `page.evaluate`, `addInitScript`, `exposeFunction`, function mocks and file paths are **local only**: the hosted server never runs caller-supplied code or touches caller-supplied paths.

## Not supported by design

- Raw CDP sessions (`newCDPSession`), `ElementHandle`/`JSHandle` APIs and custom selector engines (`selectors.register`): they execute arbitrary code or bypass the policy layer.
- Stealth/anti-detection, CAPTCHA solving and access-control circumvention.

## Test runner

`@playwright/test` features (fixtures, `expect`, projects, reporters) are planned for the separate `bashirweb-test` package; see [DEVELOPMENT_STATUS.md](../DEVELOPMENT_STATUS.md).
