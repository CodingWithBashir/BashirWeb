# BashirWeb

**Universal browser automation, web search, crawling, content extraction and AI-ready web interaction for TypeScript — built on Playwright, with a deterministic safety layer.**

BashirWeb wraps Playwright with a higher-level, safer API. It ships its own crawler and SQLite full-text search index, a workflow engine, an agent engine with persisted task state, agent and MCP tools, a test runner with parallel workers, codegen, UI mode, component testing, and test agents (planner/generator/healer). Every core feature works **without AI models, API keys, paid search APIs or cloud accounts**.

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();
const page = await bw.openPage('https://example.com/login');

await page.smart.fill('Email address', 'amina@example.com');
await page.smart.fill('Password', process.env.PASSWORD!, { sensitive: true });
await page.smart.click('Sign in button'); // ranked by role, accessible name and label

console.log(await page.extract({ format: 'markdown' }));
await bw.shutdown();
```

---

## Table of contents

- [Why BashirWeb](#why-bashirweb)
- [Install](#install)
- [Quick start](#quick-start)
- [Architecture](#architecture)
- [Browser automation](#browser-automation)
  - [Launching a browser](#launching-a-browser)
  - [Pages, contexts & isolation](#pages-contexts--isolation)
  - [Locators & smart interaction](#locators--smart-interaction)
  - [Navigation](#navigation)
  - [Network mocking & API testing](#network-mocking--api-testing)
  - [Tracing, screenshots & artifacts](#tracing-screenshots--artifacts)
  - [Dialogs, downloads & frames](#dialogs-downloads--frames)
- [Search, crawling & extraction](#search-crawling--extraction)
- [Content extraction](#content-extraction)
- [Workflows](#workflows)
- [Agent engine](#agent-engine)
- [Testing framework](#testing-framework)
  - [Test runner](#test-runner)
  - [Parallel workers & sharding](#parallel-workers--sharding)
  - [Fixtures](#fixtures)
  - [Web-first assertions](#web-first-assertions)
  - [Codegen](#codegen)
  - [UI Mode](#ui-mode)
  - [Component testing](#component-testing)
  - [Test agents](#test-agents)
- [Hosted mode](#hosted-mode)
- [Security model](#security-model)
- [CLI](#cli)
- [Configuration](#configuration)
- [Documentation](#documentation)
- [Playwright compatibility](#playwright-compatibility)
- [License](#license)

---

## Why BashirWeb

Most browser-automation tooling hands you a raw locator and a low-level API, then asks you to assemble safety, search, persistence and coordination yourself. BashirWeb starts from the opposite assumption: the browser is a **hostile, ambiguous** environment, and the operations you perform against it should be **deterministic, auditable and recoverable** by default.

Three principles drive every design decision:

1. **Determinism over guessing.** Every action waits for the element to be actionable, every locator is strict, and every interaction is ranked by accessibility — never a random pick.
2. **Auditable by default.** Every browser call passes through a policy layer: SSRF/egress checks, upload limits, redaction, approval rules. Traces, HAR recordings and console logs are captured automatically.
3. **Works without AI.** The smart layer, crawler, search index, workflows and agent engine all work without any model, key or cloud account. AI integration is optional and pluggable — you bring your own reasoning model.

## Install

```bash
npm install bashirweb
# or
pnpm add bashirweb
# or
yarn add bashirweb
```

**Requirements:** Node.js 22.16+ or 24+. Playwright browsers must be installed:

```bash
npx playwright install chromium
# or all engines:
npx playwright install
```

## Quick start

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb({
  config: {
    runtime: { dataDir: './data' },
    browser: { engine: 'chromium' },
  },
}).initialize();

// Open a page — creates a fresh, isolated browser context
const page = await bw.openPage('https://example.com');

// Smart interaction: find elements by role/name/label, not brittle CSS
await page.smart.click('Get started link');
await page.smart.fill('Search input', 'Playwright testing');

// Extract content as markdown
const markdown = await page.extract({ format: 'markdown' });
console.log(markdown);

await bw.shutdown();
```

## Architecture

BashirWeb is a monorepo of packages, all published under the `@dream_engine/*` scope. The `bashirweb` package is the unified facade that re-exports everything:

| Package | What it provides |
|---------|------------------|
| `@dream_engine/core` | Logging, events, config, errors, typed emitter |
| `@dream_engine/security` | Policy engine, SSRF/egress checks, trust boundary guard |
| `@dream_engine/browser` | Browser automation: pages, locators, contexts, network, tracing |
| `@dream_engine/testing` | Test runner, assertions, fixtures, reporters, codegen, UI mode, component testing, test agents |
| `@dream_engine/extraction` | Content extraction (HTML → markdown, plain text, structured data) |
| `@dream_engine/search` | Local crawler + SQLite full-text search index |
| `@dream_engine/workflow` | Multi-step workflow engine with state persistence |
| `@dream_engine/agent` | Agent engine: planner, task state, resume, audit logs |
| `@dream_engine/computer` | Filesystem, terminal, permission management |
| `@dream_engine/server` | HTTP server, job queue, rate limiting, remote SDK |
| `@dream_engine/storage` | SQLite document store, key-value store |

## Browser automation

### Launching a browser

```ts
const browser = await bw.browser.launch({
  engine: 'chromium',       // 'chromium' | 'firefox' | 'webkit'
  headless: true,
  channel: 'chrome',        // use Google Chrome instead of bundled Chromium
});

// Or via config:
const bw = await new BashirWeb({
  config: { browser: { engine: 'firefox', channel: 'msedge' } },
}).initialize();
```

Supported channels: `'chrome'` (Google Chrome), `'msedge'` (Microsoft Edge), `'chrome-beta'`, `'msedge-beta'`.

### Pages, contexts & isolation

Every page gets its own browser context — equivalent to a fresh browser profile with separate cookies, storage and permissions. This gives you test isolation without the overhead of launching a new browser per test.

```ts
// Open a new tab in the default context
const page1 = await bw.openPage('https://example.com');

// Or create an explicit context
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  userAgent: 'MyCustomAgent/1.0',
  storageState: './auth-state.json', // restore saved cookies/storage
});
const page2 = await context.newPage();
```

### Locators & smart interaction

BashirWeb provides two layers of element finding:

**Standard locators** — same as Playwright, with auto-waiting built in:

```ts
await page.locator('button.submit').click();
await page.getByRole('button', { name: 'Save' }).click();
await page.getByLabel('Email address').fill('user@example.com');
await page.getByText('Welcome back').click();
await page.getByTestId('cart-count').click();
```

**Smart interaction** — finds elements by human-readable descriptions, ranked by role, accessible name, label and surrounding context:

```ts
await page.smart.click('Sign in button');
await page.smart.fill('Password field', 'secret', { sensitive: true });
await page.smart.hover('Navigation menu');
```

Locators are strict: a selector matching multiple elements throws `AmbiguousElementError` instead of silently picking the first.

### Navigation

```ts
await page.goto('https://example.com');     // policy-checked (SSRF/egress)
await page.reload();
await page.back();
await page.forward();
await page.waitForURL('**/dashboard');
```

### Network mocking & API testing

```ts
// Intercept and mock requests
await page.mock('**/api/users', { json: [{ id: 1, name: 'Ana' }] });

// Or with a custom handler
await page.mock('**/api/data', async (request) => {
  if (request.url.includes('error')) return { abort: true };
  return { json: { ok: true } };
});

// API testing without a browser
const api = await bw.browser.newApiRequest();
const res = await api.get('https://api.example.com/users');
console.log(res.status, await res.json());
```

HAR record & replay is also supported:

```ts
await page.routeFromHAR('./recording.har', { update: true });
```

Mock WebSockets:

```ts
await page.mockWebSocket((url) => url.includes('wss://chat.example.com'), (ws) => {
  ws.onMessage((msg) => ws.send(JSON.stringify({ type: 'echo', data: msg })));
});
```

### Tracing, screenshots & artifacts

```ts
// Trace with DOM snapshots, network, console
await context.tracing.start({ screenshots: true, snapshots: true });
// ... interact with the page ...
await context.tracing.stop({ path: './trace.zip' });

// Screenshots
await page.screenshot({ path: './screenshot.png', fullPage: true });

// Video
await page.video(); // record video during the test

// Screencast (live JPEG frames)
const screencast = await page.startScreencast();
// ... later
await page.stopScreencast(screencast);

// PDF
await page.pdf({ path: './page.pdf' });

// Clock API — fake timers for testing time-dependent UI
await page.clock.install({ time: new Date('2026-01-01') });
await page.clock.fastForward(3600_000); // fast-forward 1 hour
```

### Dialogs, downloads & frames

```ts
// Dialogs
page.dialogs.handleNext({ accept: true });

// Downloads
const download = await page.waitForDownload();
await page.downloads.saveAs(download.id, './file.pdf');

// Frames
const frame = page.frameLocator('iframe');
await frame.getByLabel('City').fill('Paris');
```

## Search, crawling & extraction

```ts
// Crawl a site and index it locally
const crawler = bw.search.createCrawler({
  maxPages: 50,
  indexDir: './index',
});
await crawler.crawl('https://example.com');

// Full-text search
const results = await bw.search.query('playwright testing', { limit: 10 });
console.log(results);
```

## Content extraction

```ts
const markdown = await page.extract({ format: 'markdown' });
const text = await page.extract({ format: 'text' });
const structured = await page.extract({ format: 'structured', select: 'article' });
```

## Workflows

```ts
const workflow = bw.workflow.create({
  steps: [
    { id: 'navigate', action: 'goto', url: 'https://example.com' },
    { id: 'extract', action: 'extract', format: 'markdown' },
    { id: 'save', action: 'save', path: './output.md' },
  ],
});
await workflow.run();
```

## Agent engine

```ts
const agent = bw.agent.create({
  reasoning: myModel, // pluggable — bring your own model
  tasks: ['Research the Playwright API', 'Write a test plan'],
});
await agent.start();
// Tasks persist, can be resumed after interruption
```

## Testing framework

BashirWeb ships a full testing framework compatible with Playwright's model.

### Test runner

```ts
import { test, expect, runTests } from 'bashirweb';

test('page loads with expected title', async ({ page }) => {
  await page.goto('https://example.com');
  await expect(page).toHaveTitle(/Example/);
});

// Run programmatically
const summary = await runTests({
  configFile: './bashirweb.config.ts',
  parallel: 4,
});
console.log(`${summary.passed} passed, ${summary.failed} failed`);
```

### Parallel workers & sharding

```ts
await runTests({ parallel: 4 });           // 4 concurrent workers
await runTests({ parallel: 0 });           // CPU-count parallelism
await runTests({ shard: { index: 1, total: 4 } }); // shard across CI machines
```

### Fixtures

```ts
const myFixtures = test.extend({
  authenticatedPage: async ({ page }, use) => {
    await page.goto('https://example.com/login');
    await page.smart.fill('Email', 'user@example.com');
    await page.smart.fill('Password', 'pass');
    await page.smart.click('Sign in');
    await use(page);
  },
});

test('dashboard loads', async ({ authenticatedPage }) => {
  await expect(authenticatedPage).toHaveURL(/dashboard/);
});
```

### Web-first assertions

Assertions auto-retry until the condition is met or the timeout expires — no manual polling:

```ts
await expect(page).toHaveURL(/dashboard/);
await expect(page.locator('h1')).toBeVisible();
await expect(page.getByRole('button')).toBeEnabled();
await expect(page.locator('.items')).toHaveCount(5);
await expect(page).toHaveScreenshot({ name: 'homepage' });
```

### Codegen

Record browser interactions and generate test code automatically:

```ts
import { createCodegen } from 'bashirweb';

const gen = createCodegen();
await gen.attach(browser);
// ... interact with the page ...
gen.recordGoto('https://example.com');
gen.recordClick('button#submit');
gen.recordFill('input[name=user]', 'admin');

const code = gen.generate('My login test');
console.log(code); // Ready-to-use BashirWeb test file
```

### UI Mode

Interactive test runner with live discovery, filtering and watch mode:

```ts
import { createUiMode } from 'bashirweb';

const ui = await createUiMode({ watch: true });
ui.on('tests-updated', (tests) => console.log(`${tests.length} tests found`));
ui.on('run-complete', (summary) => console.log(`${summary.passed} passed`));
await ui.run();
```

### Component testing

Mount and test UI components in isolation in a real browser:

```ts
import { createComponentTesting } from 'bashirweb';

const ct = await createComponentTesting({
  mount: (component) => `<button>${component.label}</button>`,
  engine: 'chromium',
});

const ctx = await ct.newContext();
await ctx.mount({ label: 'Click me' }, 'MyButton');
await ctx.page.getByRole('button', { name: 'Click me' }).click();
await expect(ctx.page.locator('button')).toHaveText('Clicked');
```

### Test agents

AI-driven test planning, generation and healing — with a pluggable reasoning model:

```ts
import { createTestAgents } from 'bashirweb';

const agents = createTestAgents({
  reasoning: {
    complete: async (prompt) => myModel.infer(prompt),
  },
});

// Plan: break a requirement into test scenarios
const scenarios = await agents.planner.plan('Test login with invalid credentials');

// Generate: produce runnable test code
const test = await agents.generator.generate(scenarios[0]);

// Heal: diagnose and fix a failing test
const heal = await agents.healer.heal(failingCode, errorMessage);
```

## Hosted mode

Run BashirWeb as a server and connect from any client:

```ts
import { startServer } from 'bashirweb';

const server = await startServer({ port: 3000, dataDir: './data' });
console.log('Server running on http://localhost:3000');

// Client side
import { RemoteClient } from 'bashirweb';
const client = new RemoteClient('http://localhost:3000');
const page = await client.openPage('https://example.com');
```

## Security model

Every browser call passes through BashirWeb's policy layer:

- **SSRF/egress checks** — `goto()` validates URLs against private networks, metadata endpoints and blocked hosts before navigating.
- **Upload limits** — file uploads are size-checked and extension-checked.
- **Redaction** — sensitive form values and credentials are redacted from logs.
- **Approval rules** — consequential actions (delete, order, admin) can require explicit approval.
- **Artifact confinement** — screenshots, PDFs, traces and videos are written only within the data directory.

```ts
const bw = await new BashirWeb({
  config: {
    security: {
      approval: { guardSelectors: true },
      network: { allowPrivateNetworks: false },
      outputs: { allowedDirs: ['./data'] },
    },
  },
}).initialize();
```

## CLI

```bash
# Launch a browser with smart interaction
npx bashirweb open https://example.com

# Run a test suite
npx bashirweb test --parallel 4

# Run in UI mode
npx bashirweb test --ui

# Crawl and index a site
npx bashirweb crawl https://example.com --max-pages 100

# Search the local index
npx bashirweb search "query terms"

# Start the hosted server
npx bashirweb serve --port 3000
```

## Agent 1 with Chrome Extension

Agent 1 can drive your **existing Google Chrome session** — including your logged-in ChatGPT/DeepSeek/Gemini/Claude tabs — through a local Chrome extension. This means no separate browser profile, no second browser instance, and no `launchPersistentContext` against your normal profile.

### How it works

1. **Agent 1 terminal** starts a local service on `localhost:8765`
2. **Chrome extension** connects to that service from your normal Chrome
3. The extension detects AI chat tabs and relays prompts/responses
4. Agent 1 uses ChatGPT (or DeepSeek/Gemini/Claude) as its reasoning engine
5. BashirWeb remains the execution engine for browser actions

### Install the Chrome extension

1. Open `chrome://extensions` in your Google Chrome browser
2. Enable **Developer mode** (toggle in the top-right corner)
3. Click **Load unpacked**
4. Select the `packages/chrome-extension` directory from the BashirWeb repository
5. The **BashirWeb Agent 1** extension appears in your toolbar

### Start Agent 1

```bash
# Basic usage (default: --no-sandbox, port 8765)
node packages/core/agent1-terminal.mjs "Research the Playwright API and summarize the key concepts"

# Custom port
node packages/core/agent1-terminal.mjs --port 9000 "Write a test for the login flow"

# Full access mode — no security restrictions (allow all URLs, shell commands, cookie access)
node packages/core/agent1-terminal.mjs --full-access "Navigate to the admin panel and export user data"

# With sandbox (not recommended)
node packages/core/agent1-terminal.mjs --sandbox "Your task"

# Limit reasoning steps
node packages/core/agent1-terminal.mjs --max-steps 20 "Your task"
```

### Using the extension

1. Start Agent 1 with a task description (see command above)
2. Open ChatGPT (`chatgpt.com`), DeepSeek (`chat.deepseek.com`), Gemini (`gemini.google.com`), or Claude (`claude.ai`) in your normal Chrome
3. The extension auto-detects the AI tab and shows it in the popup
4. Agent 1 sends prompts through the chat website and reads the responses
5. Agent 1 executes browser actions through BashirWeb and reports results in the terminal
6. The popup shows connection status, detected AI tabs, and allows reconnection

### Full access mode

With `--full-access`:

- All URLs are allowed (no SSRF/egress restrictions)
- Shell commands can be executed when needed
- Authentication cookies and passwords can be accessed when the user grants permission
- No approval prompts for consequential actions
- The user has granted full access — the agent operates without security guardrails

### Chrome requirements

- Google Chrome installed at `/opt/google/chrome/google-chrome`
- Normal Chrome profile at `~/.config/google-chrome`
- `--no-sandbox` is used by default (as requested)
- Your normal Chrome profile is **never** modified or launched against

## Configuration

BashirWeb accepts configuration via a config file (`bashirweb.config.ts`), programmatic options, or environment variables:

```ts
// bashirweb.config.ts
export default {
  runtime: {
    mode: 'local',
    dataDir: './data',
  },
  browser: {
    engine: 'chromium',
    headless: true,
    channel: 'chrome',
    timeout: 30_000,
  },
  test: {
    testDir: './tests',
    testMatch: ['**/*.test.ts', '**/*.spec.ts'],
    timeout: 30_000,
    retries: 2,
    parallel: 4,
    reporter: [['html'], ['list']],
    webServer: {
      command: 'npm run dev',
      url: 'http://localhost:3000',
      timeout: 60_000,
    },
  },
  search: {
    indexDir: './index',
  },
  security: {
    approval: { guardSelectors: true },
  },
};
```

## Documentation

Full documentation is available in the repository:

- [`docs/getting-started.md`](https://github.com/CodingWithBashir/BashirWeb/blob/main/docs/getting-started.md) — Installation and first steps
- [`docs/browser.md`](https://github.com/CodingWithBashir/BashirWeb/blob/main/docs/browser.md) — Browser automation API
- [`docs/testing.md`](https://github.com/CodingWithBashir/BashirWeb/blob/main/docs/testing.md) — Testing framework
- [`docs/configuration.md`](https://github.com/CodingWithBashir/BashirWeb/blob/main/docs/configuration.md) — Full configuration reference
- [`docs/migrating-from-playwright.md`](https://github.com/CodingWithBashir/BashirWeb/blob/main/docs/migrating-from-playwright.md) — Migration guide from Playwright
- [`AUDIT_REPORT.md`](https://github.com/CodingWithBashir/BashirWeb/blob/main/AUDIT_REPORT.md) — Full Playwright compatibility matrix

## Playwright compatibility

BashirWeb is built on Playwright and follows its API closely. The full member-by-member compatibility map (647+ Playwright members and events) is maintained in [`playwright-compat/api-map.json`](https://github.com/CodingWithBashir/BashirWeb/blob/main/playwright-compat/api-map.json) and audited in [`AUDIT_REPORT.md`](https://github.com/CodingWithBashir/BashirWeb/blob/main/AUDIT_REPORT.md).

Key Playwright features covered:

- ✅ Cross-browser: Chromium, Firefox, WebKit
- ✅ Google Chrome & Microsoft Edge channel support
- ✅ Auto-waiting & web-first assertions
- ✅ Locators (`getByRole`, `getByLabel`, `getByText`, `getByTestId`, `getByPlaceholder`)
- ✅ Network mocking (`page.mock`, HAR replay, mock WebSockets)
- ✅ API testing (`ApiRequest`)
- ✅ Tracing, screenshots, video, screencast, PDF
- ✅ Clock API (fake timers)
- ✅ ARIA snapshots
- ✅ Test runner with parallel workers, sharding, retries, fixtures
- ✅ Reporters: HTML, JSON, JUnit, list, dot, terminal
- ✅ Codegen
- ✅ UI Mode (watch mode)
- ✅ Component testing
- ✅ Test agents (planner, generator, healer)
- ✅ Storage state reuse, device emulation, WebAuthn

## License

MIT
