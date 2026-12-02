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

| Group                | Methods                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Navigation           | `goto(url, policy?)`, `reload()`, `back()`, `forward()`, `setContent(html)`, `url()`, `title()`, `content()`                                                                                           |
| Selector interaction | `click`, `doubleClick`, `rightClick`, `hover`, `tap`, `focus`, `type`, `fill`, `select`, `check`, `uncheck`, `press(key, { selector? })`, `dragAndDrop(source, target)`, `uploadFile(selector, files)` |
| Waiting              | `waitFor({ selector, state, text, url, networkIdle, loadState, time, timeout })` or `waitFor('css')`                                                                                                   |
| Reading              | `textContent(selector)`, `extract({ format })`, `inspect()`, `screenshot()`, `consoleMessages()`, `evaluate(fn, arg)`                                                                                  |
| Tabs and frames      | `waitForPopup(trigger)`, `context.pages()`, `bringToFront()`, `frames()`, `frame(nameOrUrlPart)` (iframes; shadow DOM is pierced by selectors and the smart engine)                                    |
| Files                | `waitForDownload(trigger)`, `downloads.list()`, `uploadFile()` (only from `security.uploads.allowedDirs`)                                                                                              |
| Dialogs              | `dialogs.history`, `dialogs.handleNext({ accept, promptText })`. Alerts are acknowledged; confirms and prompts are dismissed unless you say otherwise.                                                 |
| Sub-systems          | `smart`, `visual`, `network`, `navigation`                                                                                                                                                             |

Selector methods accept CSS, Playwright selectors (`text=…`, `role=button[name="Save"]`) and XPath (strings starting with `//`).

### Navigation

`goto` returns a `NavigationResult` with the final URL, HTTP status, the redirect chain and timing. It waits for the load state and then, on single-page apps, for client-side rendering to settle. Policy options include `waitUntil`, `timeout`, `retries` (transient network errors only), `maxRedirects` and `failOnHttpError`. Redirects into forbidden destinations raise `SecurityError`, and the page is reset to `about:blank`.

### Network monitoring

```ts fragment
const summary = page.network.summary(); // counts by type/status, bytes, failures, blocked
const failed = page.network.list({ failedOnly: true });
await page.network.block({ resourceTypes: ['image', 'media'] });
```

Recorded URLs and headers are redacted. Tokens in query strings, `Authorization` and `Cookie` headers never reach logs or results.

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

Subscribe with `bw.events.on(name, handler)`. Each subscription returns an unsubscribe function. Events: `browser:launched`, `browser:closed`, `page:created`, `page:closed`, `navigation:started`, `navigation:completed`, `navigation:failed`, `element:found`, `element:clicked`, `element:filled`, `interaction:failed`, `locator:recovered`, `network:request`, `network:response`, `network:blocked` (a request or WebSocket denied by the network policy: `{ pageId, url, reason }`), `download:started`, `download:completed`, `workflow:started`, `workflow:completed`, `workflow:failed`, `session:created`, `session:expired`, `session:destroyed`, `crawler:started`, `crawler:progress`, `crawler:completed`.

## Errors

All errors extend `BashirWebError` with `code`, `retryable`, redacted `details` and an optional `hint`. Codes: `BROWSER_LAUNCH`, `BROWSER_CONNECTION`, `NAVIGATION`, `ELEMENT_NOT_FOUND`, `AMBIGUOUS_ELEMENT`, `INTERACTION`, `TIMEOUT`, `SEARCH`, `CRAWL`, `EXTRACTION`, `SESSION`, `WORKFLOW`, `SECURITY`, `APPROVAL_REQUIRED`, `CONFIGURATION`, `RUNTIME`, `CANCELLED`, `VALIDATION`. `serializeError(e)` produces the JSON shape used by the HTTP API and agent tools.
