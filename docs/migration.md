# Migration Guide

This guide covers moving **into** BashirWeb from other browser-automation tools, and moving **between BashirWeb versions**. BashirWeb is built on Playwright, so most browser-API code maps almost mechanically; the differences that matter are the safety layer, the runtime abstraction, and a few deliberate behavioural choices. For the full Playwright-member-by-member map, see [Migrating from Playwright](migrating-from-playwright.md).

## Table of contents

- [From Playwright](#from-playwright)
- [From Puppeteer](#from-puppeteer)
- [From a raw CDP / DevTools script](#from-a-raw-cdp--devtools-script)
- [From Playwright Test or another test runner](#from-playwright-test-or-another-test-runner)
- [Runtime: local vs remote](#runtime-local-vs-remote)
- [The safety layer you inherit](#the-safety-layer-you-inherit)
- [Migrating between BashirWeb versions](#migrating-between-bashirweb-versions)
- [Common migration patterns](#common-migration-patterns)
- [Troubleshooting migrations](#troubleshooting-migrations)

## From Playwright

BashirWeb wraps Playwright's `Browser`, `BrowserContext` and `Page` behind `BashirPage`, `BashirContext` and `BashirWeb`. The `by.*` locator builder accepts the same selector strings Playwright uses (role, label, text, test id, CSS, with the same filters), so most locator code is unchanged.

```ts nocheck
// Playwright
import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await (await browser.newContext()).newPage();
await page.goto('https://example.com');
await page.getByRole('button', { name: 'Submit' }).click();

// BashirWeb — same selectors, policy-checked
import { BashirWeb } from 'bashirweb';
const bw = new BashirWeb({ config: { browser: { engine: 'chromium' } } });
await bw.initialize();
const page2 = await bw.openPage('https://example.com');
await page2.getByRole('button', { name: 'Submit' }).click();
```

Key differences to watch for:

- **Lifecycle.** Call `await bw.initialize()` once and reuse the instance. `openPage(url)` opens a new page in a fresh context by default; you do not launch a browser per script.
- **Element actions.** Element operations go through `page.locator(selector).fill() / .click() / .press() / .isVisible()` (a `BashirLocator`). Frame operations that need a timeout use `page.mainFrame().waitForTimeout(ms)`.
- **Consequential actions.** Form submits, downloads and other actions classified as destructive are held behind the approval gate and **denied by default** unless you wire an approval handler. See [Security model](security.md).
- **Remote mode.** Set `runtime: 'remote'` with `endpoint` and `token` to talk to a hosted server instead of owning a local browser process. The same API works in both modes.

For the exhaustive member map (647 Playwright 1.65 members and events) and per-feature status, see [Migrating from Playwright](migrating-from-playwright.md) and [AUDIT_REPORT.md](../AUDIT_REPORT.md).

## From Puppeteer

Puppeteer and Playwright share a CDP-based model, so the mapping is mostly a method-name translation.

```ts nocheck
// Puppeteer
const puppeteer = require('puppeteer');
const browser = await puppeteer.launch();
const page = await browser.newPage();
await page.goto('https://example.com');
await page.type('#email', 'user@example.com');
await page.click('#submit');

// BashirWeb
import { BashirWeb } from 'bashirweb';
const bw = new BashirWeb();
await bw.initialize();
const page2 = await bw.openPage('https://example.com');
await page2.locator('#email').fill('user@example.com');
await page2.locator('#submit').click();
```

- `page.type(sel, text)` → `page.locator(sel).fill(text)`.
- `page.$eval` / `page.evaluate` → `page.evaluate(fn)` (BashirWeb exposes Playwright's evaluate surface).
- `page.waitForSelector` → `page.locator(sel).waitFor()` or `page.waitForSelector(sel)`.
- Launch options (`headless`, `args`, `executablePath`) map to the `browser` config block; see [Configuration reference](configuration.md).

## From a raw CDP / DevTools script

If you drive Chrome over the DevTools Protocol directly, you lose the safety and persistence layers. In BashirWeb you keep CDP-level capability where it matters (mocking, tracing, HAR) but get policy checks and a real browser lifecycle for free.

- Replace manual CDP `Target.createTarget` / `Page.navigate` calls with `bw.openPage(url)`.
- Request and WebSocket mocking, HAR record/replay and traces are available through the Playwright feature surface documented in [Browser automation](browser.md).
- If you previously ran a long-lived browser yourself, switch to `bw.initialize()` + `bw.close()` so the runtime manages the process.

## From Playwright Test or another test runner

BashirWeb ships its own test runner (`@bashirweb/testing`) with fixtures, `expect` assertions and reporters (dot, list, JSON, JUnit, HTML). You can keep Playwright Test if you prefer — the browser-fixture API is compatible — but migrating gives you policy-checked pages and the built-in reporter output.

```ts nocheck
// Playwright Test
import { test, expect } from '@playwright/test';
test('works', async ({ page }) => {
  await page.goto('https://example.com');
  await expect(page.locator('h1')).toHaveText('Welcome');
});

// BashirWeb testing
import { test, expect } from '@bashirweb/testing';
test('works', async ({ page }) => {
  await page.goto('https://example.com');
  await expect(page.locator('h1')).toHaveText('Welcome');
});
```

See [Testing framework](testing.md) for fixtures, expect and reporters, and [Migrating from Playwright](migrating-from-playwright.md) for locator-level compatibility.

## Runtime: local vs remote

The single most important migration concept is the **runtime**. A `BashirWeb` instance is either:

- **local** (default) — it owns a browser process and the data directory on this machine; or
- **remote** — it talks to a hosted server over HTTP, scoped to your token.

```ts nocheck
// local
const bw = new BashirWeb({ config: { browser: { engine: 'chromium' } } });

// remote
const bw = new BashirWeb({ runtime: 'remote', endpoint: 'http://localhost:7070', token: process.env.BW_TOKEN! });
```

The same script, workflow and agent plan run against either runtime without code changes. When you migrate a script that previously assumed a local browser, you only need to choose the runtime; the API surface is identical. See [Hosted server](server.md) for the server, routes and WebSocket progress streaming.

## The safety layer you inherit

By adopting BashirWeb you inherit a stacked safety model that raw Playwright/Puppeteer code does not have. Review these before migrating consequential workflows:

- **SSRF / egress proxy.** Unsafe destinations (private networks, cloud metadata endpoints, DNS-rebinding, unsafe redirects) are blocked at connection time. For connected browsers, checks run against DNS-resolved addresses.
- **Approval gate.** Consequential actions (purchases, deletions, payments, publishing, sending messages, account changes) are **denied by default** and never auto-retried. Wire an approval handler to decide them explicitly.
- **Redaction.** Credentials are scrubbed from headers, URLs, logs and artifacts.
- **Deterministic interaction.** `page.smart.*` ranks candidates and refuses to guess; it will not click an ambiguous match.
- **Untrusted content.** AI output and extracted page content are treated as untrusted text and never used to bypass safeguards.

See [Security model](security.md) for the full policy, localization tables and the approval API.

## Migrating between BashirWeb versions

BashirWeb follows semantic versioning. This section notes the breaking and additive changes that affect migration between minor versions. The authoritative record is [CHANGELOG.md](../CHANGELOG.md).

### v0.6 – v0.10 highlights

- **Crawl pause/resume and change detection** (v0.9): the crawler gained checkpoint-based pause/resume and incremental change detection. Crawl job results now include per-page outcomes; `crawl_fingerprints` is created automatically when change detection is enabled. See [Crawling](crawling.md).
- **Credential-based login** (v0.10): `loginTo(page, opts)` performs an authorized-credentials login and handles a CAPTCHA that appears during _your own_ login by asking you to solve it (human-in-the-loop). It does **not** bypass CAPTCHAs automatically. See [Browser automation](browser.md) and [Security model](security.md).
- **Untrusted-content marking** (v0.10): agent output and extracted content are explicitly marked untrusted and never feed back into policy decisions.
- **Testing framework** (v0.7): `@bashirweb/testing` with fixtures, expect and reporters. See [Testing framework](testing.md).
- **WebSocket job progress** (v0.10): long-running jobs report progress over a WebSocket stream on the hosted server.

### General migration rules

- **Read the CHANGELOG** for the version you are moving to before upgrading.
- **Re-run `pnpm run compat`** after upgrading — it verifies the Playwright compatibility map is still honest against your installed versions.
- **Re-run `pnpm run docs`** — it typechecks the documentation snippets and fails on drift, catching API changes that affect examples.
- **Typecheck and test** with `pnpm typecheck` and `pnpm test` before switching runtime or promoting to production.

## Common migration patterns

### Opening and closing a browser

```ts nocheck
const bw = new BashirWeb();
await bw.initialize();
try {
  const page = await bw.openPage('https://example.com');
  // ... work ...
} finally {
  await bw.close();
}
```

### Credentials login (authorized, human-in-the-loop)

```ts nocheck
import { loginTo } from 'bashirweb';
const result = await loginTo(page, {
  url: 'https://example.com/login',
  username: process.env.MY_USER!,
  password: process.env.MY_PASSWORD!,
  onCaptcha: async (captcha) => {
    // Prompt the human to solve their own login CAPTCHA. Never solve it automatically.
    await promptHuman(captcha);
  },
});
```

### Crawling with pause/resume

```ts nocheck
const run = await bw.crawl({ seeds: ['https://example.com/'], maxPages: 50 });
await run.pause();
// ... later ...
await run.resume();
```

See [Crawling](crawling.md) for the full crawl API, robots/sitemap handling and change detection.

## Troubleshooting migrations

| Symptom                               | Likely cause                                   | Fix                                                                                                   |
| ------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `approval required` on a submit/click | The action is classified as consequential      | Wire an approval handler or adjust per-site policy (see [Security model](security.md))                |
| `SSRF` / connection blocked           | The URL targets a private/metadata destination | Move the target behind an allow-listed host or use the hosted server's `BASHIRWEB_ALLOWED_HOSTS`      |
| Browser does not launch               | Playwright's managed browser is not installed  | Run `bashirweb browser install chromium` (add `--with-deps` on Linux) or set `browser.executablePath` |
| Locator matches multiple elements     | Ambiguous selector                             | Use `by.*` with a role/label/test-id filter, or `page.smart.*` to rank candidates                     |
| `runtime` option ignored              | Using the wrong option name                    | Use `runtime: 'remote'` with `endpoint` and `token` (there is no top-level `remote` boolean)          |
| Docs gate fails after upgrade         | API drift in a snippet                         | Re-run `pnpm run docs` and fix the reported code block                                                |

For environment and build issues, see [Troubleshooting](troubleshooting.md) and [Installation](installation.md).
