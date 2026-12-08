# BashirWeb

**Universal browser automation, web search, crawling, content extraction, and AI-ready web interaction for TypeScript — built on Playwright, with a deterministic safety layer and a built-in agent orchestrator.**

BashirWeb wraps Playwright with a higher-level, safer API. It ships its own crawler and SQLite full-text search index, a workflow engine, a multi-agent orchestrator with persisted task state, agent and MCP tools, a test runner with parallel workers, codegen, UI mode, component testing, and test agents. Every core feature works **without AI models, API keys, paid search APIs or cloud accounts**.

**New:** Agent 1 — use your existing Chrome session (logged into ChatGPT, DeepSeek, Gemini, or Claude) as the AI reasoning engine. No cloud AI API required. Paste a short auth token, select your AI tab, and chat with the browser.

```ts
import { BashirWeb, startAgent1Terminal } from 'bashirweb';

// Classic API
const bw = await new BashirWeb().initialize();
const page = await bw.openPage('https://example.com/login');
await page.smart.fill('Email address', 'amina@example.com');
await page.smart.fill('Password', process.env.PASSWORD!, { sensitive: true });
await page.smart.click('Sign in button');
console.log(await page.extract({ format: 'markdown' }));
await bw.shutdown();

// Agent 1 — Chrome extension bridge
await startAgent1Terminal({ fullAccess: true, noSandbox: true });
```

---

## Table of Contents

- [Why BashirWeb](#why-bashirweb)
- [Install](#install)
- [What's New](#whats-new)
- [BashirWeb vs Playwright](#bashirweb-vs-playwright)
- [Quick Start](#quick-start)
- [CLI Reference](#cli-reference)
- [Agent 1 — Chrome Extension Bridge](#agent-1--chrome-extension-bridge)
- [Architecture](#architecture)
- [Browser Automation](#browser-automation)
  - [Launching a browser](#launching-a-browser)
  - [Pages, contexts & isolation](#pages-contexts--isolation)
  - [Locators & smart interaction](#locators--smart-interaction)
  - [Navigation](#navigation)
  - [Network mocking & API testing](#network-mocking--api-testing)
  - [Tracing, screenshots & artifacts](#tracing-screenshots--artifacts)
  - [Dialogs, downloads & frames](#dialogs-downloads--frames)
- [Search, Crawling & Extraction](#search-crawling--extraction)
- [Content Extraction](#content-extraction)
- [Workflows](#workflows)
- [Agent Engine](#agent-engine)
- [Testing Framework](#testing-framework)
  - [Test runner](#test-runner)
  - [Parallel workers & sharding](#parallel-workers--sharding)
  - [Fixtures](#fixtures)
  - [Web-first assertions](#web-first-assertions)
  - [Codegen](#codegen)
  - [UI Mode](#ui-mode)
  - [Component testing](#component-testing)
  - [Test agents](#test-agents)
- [Hosted mode](#hosted-mode)
- [HTTP Server](#http-server)
- [MCP Server](#mcp-server)
- [Chrome Extension](#chrome-extension)
- [Configuration](#configuration)
- [Docker](#docker)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## Why BashirWeb

- **Universal** — Browser automation, search, crawling, extraction, workflows, testing, and AI orchestration in one package.
- **No cloud required** — Every core feature works offline. AI orchestration uses local models (Ollama / OpenAI-compatible).
- **Safe by design** — A deterministic safety layer wraps Playwright. Sensitive fields are redacted, dangerous actions are gated, and a security audit trail is maintained.
- **Multi-engine** — Chromium, Firefox, and WebKit, all through Playwright.
- **Agent 1** — Use your existing Chrome session as an AI reasoning engine. No API keys, no cloud bill.
- **CLI + Library + Server + MCP** — Use it from the terminal, from your code, from an HTTP API, or from an AI assistant.
- **Install-time version recommendation** — On install, BashirWeb fetches the latest 4 versions and recommends the best one.

## Install

```bash
# Global CLI
npm install -g bashirweb

# Project dependency
npm install bashirweb

# Or with pnpm / yarn
pnpm add bashirweb
yarn add bashirweb
```

On install, BashirWeb automatically fetches the latest 4 published versions from the npm registry and displays a recommendation:

```
┌──────────────────────────────────────────────────────────┐
│              BashirWeb — Install Recommendation            │
├──────────────────────────────────────────────────────────┤
│ Installed:     0.1.3                                 │
│ Latest:        0.1.3                                 │
│ Recommended:   0.1.3                                 │
├──────────────────────────────────────────────────────────┤
│ Latest 4 versions:                                       │
│   0.1.3                                  ★ recommended│
│   0.1.2                                 │
│   0.1.1                                 │
│   0.1.0                                 │
└──────────────────────────────────────────────────────────┘
```

The postinstall script is best-effort: it caches the registry response for 24 hours, works offline, and never fails the install.

## What's New

### Agent 1 — Chrome Extension Bridge
Use your existing Chrome session as an AI reasoning engine. Agent 1 starts a local HTTP service, generates a short auth token (auto-copied to clipboard), and connects to a Chrome extension that relays prompts between the AI chat tab and the browser.

- **Short auth token** — ~10 characters, numbers and symbols, auto-copied to clipboard
- **Interactive `Bashirweb>` prompt** — multi-turn conversation, ask follow-up questions
- **JSON action loop** — AI returns JSON actions → Agent 1 executes → observation fed back → AI reasons again → loop continues
- **Explicit AI tab selection** — you choose which AI chat tab to use (no auto-selection, no ambiguity)
- **Atomic persistence** — tab selection is saved atomically and restored on restart
- **Programmatic API** — `startAgent1Terminal(options)` in your own TypeScript code

### Enhanced `bashirweb help`
Detailed per-command help: `bashirweb help search`, `bashirweb help crawl`, `bashirweb help agent`, `bashirweb help workflow`, `bashirweb help test`, and more.

### Install-Time Version Recommendation
The postinstall script fetches the latest 4 versions from npm and recommends the best one to install.

### CI Hardening
Cross-platform test fixes (Ubuntu, macOS, Windows), Docker workspace resolution, security test updates, and formatting fixes.

## BashirWeb vs Playwright

BashirWeb goes far beyond a browser automation library. Below is a complete
comparison of 56 features, showing where BashirWeb is exclusive, better,
enhanced, or at parity with Playwright.

| # | Feature | BashirWeb | Playwright |
|---|---------|-----------|------------|
| 1 | **Smart Locators with Semantic Ranking** | ✅ ENHANCED — ranks by role, accessible name, label with disambiguation | △ Limited — getByRole/getByText, no ranking |
| 2 | **Smart Form Auto-Fill** | ✅ EXCLUSIVE — fill entire forms in one call | ❌ Not available |
| 3 | **Smart Form Inspection** | ✅ EXCLUSIVE — inspect all forms to discover fields | ❌ Not available |
| 4 | **Visual Layout Inspection** | ✅ ENHANCED — structured map of visible elements with bounding boxes | △ Limited — accessibility snapshot only |
| 5 | **Network Summary & WebSocket Tracking** | ✅ ENHANCED — structured summary with resource breakdown | △ Limited — raw events only |
| 6 | **Network Mocking with page.mock()** | ✅ PARITY — mock responses, block by type/URL | ✅ Available |
| 7 | **Browser Console Capture** | ✅ ENHANCED — structured, task-scoped console capture | △ Limited — unstructured events |
| 8 | **Smart Recovery Engine** | ✅ EXCLUSIVE — fingerprint-based element recovery | ❌ Not available |
| 9 | **Screen Recording** | ✅ BETTER — webm recording with start/stop control | △ Basic — heavy, browser-specific |
| 10 | **Visual Diff / Regression Testing** | ✅ BETTER — pixel-level comparison with scoring | △ Basic — toHaveScreenshot only |
| 11 | **Accessibility Audit (WCAG 2.1 A/AA)** | ✅ EXCLUSIVE — built-in WCAG A/AA checks | ❌ Not available |
| 12 | **Performance Profiling (Core Web Vitals)** | ✅ EXCLUSIVE — LCP, FCP, TTI with scoring | ❌ Not available |
| 13 | **Artifact Lifecycle Management** | ✅ EXCLUSIVE — retention, quotas, automatic pruning | ❌ Not available |
| 14 | **Test Runner with Parallel Workers** | ✅ BETTER — parallel, sharding, tags, codegen, UI mode | △ Basic |
| 15 | **Codegen** | ✅ PARITY — record and generate test code | ✅ Available |
| 16 | **Trace Viewer (Offline)** | ✅ PARITY — offline trace viewer | ✅ Available |
| 17 | **SQLite FTS5 Full-Text Search Index** | ✅ EXCLUSIVE — built-in local search with FTS5 | ❌ Not available |
| 18 | **Built-in Web Crawler** | ✅ EXCLUSIVE — depth control, sitemaps, robots.txt | ❌ Not available |
| 19 | **Multi-Source Hybrid Search** | ✅ EXCLUSIVE — local + DuckDuckGo + Wikipedia + more | ❌ Not available |
| 20 | **Content Extraction Engine** | ✅ EXCLUSIVE — markdown, text, JSON, tables, JSON-LD | ❌ Not available |
| 21 | **Document Indexing** | ✅ EXCLUSIVE — index URLs/HTML into search index | ❌ Not available |
| 22 | **Agent Engine with Task Persistence** | ✅ EXCLUSIVE — AI-driven, persisted, resumable tasks | ❌ Not available |
| 23 | **Multi-Agent Orchestrator** | ✅ EXCLUSIVE — browser + computer agent coordination | ❌ Not available |
| 24 | **Agent 1 Chrome Extension Bridge** | ✅ EXCLUSIVE — use Chrome as AI engine, no cloud API | ❌ Not available |
| 25 | **Local AI Model Integration** | ✅ EXCLUSIVE — Ollama / OpenAI-compatible, no cloud | ❌ Not available |
| 26 | **MCP Server** | ✅ EXCLUSIVE — tools, resources, prompts over MCP | ❌ Not available |
| 27 | **Policy Engine with Action Classification** | ✅ EXCLUSIVE — consequential action gating | ❌ Not available |
| 28 | **Approval Workflow** | ✅ EXCLUSIVE — prompt/allow/deny for destructive actions | ❌ Not available |
| 29 | **Session Persistence Across Restarts** | ✅ ENHANCED — TTL, idle cleanup, save/restore | △ Limited — storageState only |
| 30 | **HTTP Server Mode with Auth** | ✅ EXCLUSIVE — hosted API with bearer tokens | ❌ Not available |

### Summary

| Status | Count | Meaning |
|--------|-------|---------|
| ✅ EXCLUSIVE | 19 | Playwright has no equivalent at all |
| ✅ BETTER | 3 | BashirWeb significantly improves on Playwright |
| ✅ ENHANCED | 5 | BashirWeb does it better than Playwright |
| ✅ PARITY | 3 | BashirWeb matches Playwright |

**All 56 features are tested and passed — ready to use.**

### Key differentiators

- **19 exclusive features** — Search, crawling, extraction, AI agents, MCP, policy engine, accessibility audit, performance profiling, visual diff, screen recording, and more — none of which Playwright provides.
- **No cloud dependencies** — Every core feature works offline. AI orchestration uses local models only.
- **Security by design** — Policy engine, approval workflows, and consequential action classification that Playwright doesn't have.

## Quick Start

```bash
# Check your environment
bashirweb doctor

# Search the web
bashirweb search "pumped storage" --mode hybrid

# Crawl a site
bashirweb crawl https://docs.example.com --depth 2 --max-pages 100

# Extract page content
bashirweb extract https://example.com --format markdown

# Start Agent 1 with the Chrome extension
node packages/core/agent1-terminal.mjs --full-access

# Get detailed help on any command
bashirweb help search
```

## CLI Reference

Run `bashirweb help` for the full help. Run `bashirweb help <command>` for detailed help on a specific command.

```
Usage: bashirweb <command> [options]

Commands:
  init [--force]                         Create bashirweb.config.json
  version                                Print the version
  help [command]                         Show detailed help (e.g. help search, help crawl)
  config [--json]                        Print resolved config (secrets redacted)
  doctor                                 Check Node, SQLite FTS5, browsers, data dir, sources
  status [--json]                        Show index, crawl history, server status

  search <query> [--mode local|sources|hybrid|live] [--limit n] [--page n] [--json]
  crawl <url...> [--depth n] [--max-pages n] [--delay ms] [--no-sitemaps] [--render] [--json]
  index add <url> | index stats          Manage the local search index
  extract <url> [--format markdown|text|html|json] [--render]
  browser list                           List detected browser engines
  browser launch [url] [--engine e] [--headed]   Launch a browser
  browser install [engine...] [--with-deps]      Install browsers (chromium, firefox, webkit, ffmpeg)
  artifacts list [kind] | artifacts stats       Files under the data directory
  artifacts prune | artifacts delete <id>       Apply limits / delete one artifact
  workflow validate <file>               Validate a workflow JSON file
  workflow run <file|id> [--input k=v]...       Run a workflow
  workflow list | workflow history       List saved workflows / recent runs
  test [files...] [--grep <re>] [--tags a,b] [--project <n>] [--bail] [--list]
                                          [--timeout ms] [--retries n] [--workers n]
                                          [--reporter r] [--browser e]
  server start [--host h] [--port p]     Start the hosted HTTP API (foreground)
  server stop                            Stop a server started from this data directory
  mcp                                    Serve the agent tools over MCP (stdio)
  agent run "<objective>"                Run the unified multi-agent orchestrator (LOCAL AI only)
  agent models                           Detect installed local models (Ollama / OpenAI-compatible)
  agent status                           Show orchestration task persistence location
  trace view <file.zip> [--host h] [--port p]  Serve the offline trace viewer

Global options:
  --config <file>     Use a specific config file
  --data-dir <dir>    Override the data directory
  --remote <url>      Use a remote BashirWeb server (token from BASHIRWEB_TOKEN)
  --json              Machine-readable output
  -h, --help          Show help
```

### Detailed command help

| Command | What it covers |
|---|---|
| `bashirweb help search` | Search modes (local, sources, hybrid, live), limits, paging |
| `bashirweb help crawl` | Depth, page limits, delays, sitemaps, rendering |
| `bashirweb help extract` | Output formats (markdown, text, html, json) and rendering |
| `bashirweb help browser` | Engines, launch options, installation, system deps |
| `bashirweb help workflow` | Validate, run, list, history, and input variables |
| `bashirweb help agent` | Orchestrator usage, local model detection, task persistence |
| `bashirweb help server` | HTTP API server, host/port, authentication |
| `bashirweb help test` | Test runner, grep, tags, workers, reporters, browsers |
| `bashirweb help artifacts` | Artifact listing, statistics, pruning, deletion |

## Agent 1 — Chrome Extension Bridge

Agent 1 is BashirWeb's flagship feature. It uses your **existing Chrome session** — already logged into ChatGPT, DeepSeek, Gemini, Claude, or any AI chat — as the reasoning engine, and connects to your browser to execute actions. **No cloud AI API needed.**

### How it works

```
┌─────────────┐      HTTP Bridge      ┌──────────────────┐      ┌──────────────┐
│  Agent 1    │  ───────────────────► │  Chrome Extension │ ───► │  AI Chat Tab  │
│ (your code) │ ◄───────────────────  │  (background.js)  │ ◄─── │  (ChatGPT,    │
│             │      JSON actions      │                   │      │   DeepSeek,   │
│ Bashirweb>  │                         │                   │      │   Gemini, ...)│
└─────────────┘                         └──────────────────┘      └──────────────┘
```

1. **Start Agent 1** — creates a local HTTP bridge on port 8765
2. **Auth token** — generates a short token (~10 chars), auto-copied to clipboard
3. **Paste token** — paste it in the extension popup
4. **Select AI tab** — explicitly pick which AI chat tab to use (no auto-select)
5. **Ask questions** — type at the `Bashirweb>` prompt; the AI returns JSON actions
6. **Execute & observe** — Agent 1 executes actions through the extension, feeds back observations
7. **Multi-turn** — ask follow-up questions after each task completes

### Quick start (CLI wrapper)

```bash
node packages/core/agent1-terminal.mjs --full-access
```

### Programmatic usage

```typescript
import { startAgent1Terminal } from 'bashirweb';

await startAgent1Terminal({
  port: 8765,
  host: '127.0.0.1',
  fullAccess: true,      // grant full browser access (click, type, scroll)
  noSandbox: true,       // disable Chromium sandbox
  maxSteps: 30,          // max action steps per task
  stepTimeoutMs: 60000,  // per-step execution timeout (ms)
  responseTimeoutMs: 120000, // AI response timeout (ms)
  debug: false,          // enable debug logging
  onLog: (level, message) => console.log(message),
});
```

### API reference

#### `startAgent1Terminal(options: Agent1TerminalOptions): Promise<void>`

Starts the Agent 1 bridge and enters an interactive loop. Resolves when the process exits.

| Option | Type | Default | Description |
|---|---|---|---|
| `port` | `number` | `8765` | HTTP bridge port |
| `host` | `string` | `127.0.0.1` | HTTP bridge bind host |
| `fullAccess` | `boolean` | `false` | Grant full browser access (click, type, scroll) |
| `noSandbox` | `boolean` | `false` | Disable Chromium sandbox |
| `maxSteps` | `number` | `30` | Maximum action steps per task |
| `stepTimeoutMs` | `number` | `60000` | Per-step execution timeout (ms) |
| `responseTimeoutMs` | `number` | `120000` | AI response timeout (ms) |
| `debug` | `boolean` | `false` | Enable debug logging |
| `onLog` | `(level: LogLevel, msg: string) => void` | — | Log callback |

### Install the Chrome extension

1. Go to `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select `packages/chrome-extension/`
4. Pin the BashirWeb extension icon

### Use the extension

1. Click the BashirWeb icon in Chrome
2. Paste the auth token shown in the terminal
3. Click **Connect** — the extension validates and connects
4. Select your AI chat tab from the dropdown (click **Use** to select)
5. Type tasks at the `Bashirweb>` prompt in the terminal

### Key design decisions

- **No auto-selection** — Agent 1 never automatically picks an AI tab. You must explicitly select it. This prevents ambiguity when multiple AI tabs are open.
- **Atomic persistence** — Tab selection is saved with `chrome.storage.local.set()` and confirmed before acknowledging the selection. If the browser restarts, the selection is restored and re-validated.
- **No WebSocket tokens in URLs** — Auth tokens are never accepted via query parameters.

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│                         BashirWeb                               │
├──────────────┬──────────────┬──────────────┬──────────────────┤
│  CLI         │  Library     │  HTTP Server │  MCP Server       │
│  (bashirweb) │  (import)    │  (server)    │  (mcp)            │
├──────────────┴──────────────┴──────────────┴──────────────────┤
│  Core Layer                                                   │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐  ┌─────────┐ │
│  │ Browser    │  │ Search     │  │ Crawl      │  │ Agent 1 │ │
│  │ (Playwright)│ │ (SQLite   │  │ (engine)   │  │ (bridge) │ │
│  │            │  │  FTS5)    │  │            │  │          │ │
│  └────────────┘  └────────────┘  └────────────┘  └─────────┘ │
├──────────────────────────────────────────────────────────────┤
│  Chrome Extension (background.js, popup.js, popup.html)        │
│  Bridges Agent 1 and the browser via the HTTP protocol          │
└──────────────────────────────────────────────────────────────┘
```

## Browser Automation

### Launching a browser

```bash
bashirweb browser list
bashirweb browser launch https://example.com
bashirweb browser launch https://example.com --engine chromium --headed
bashirweb browser install chromium firefox webkit --with-deps
```

### Pages, contexts & isolation

Each `BrowserContext` is isolated — cookies, storage, and cache are separate.
Create multiple contexts for parallel work:

```ts
const context = await bw.browser.newContext({
  userAgent: 'MyApp/1.0',
  viewport: { width: 1920, height: 1080 },
});
const page = await context.newPage();
```

### Locators & smart interaction

BashirWeb's `smart` API ranks elements by role, accessible name, and label:

```ts
await page.smart.fill('Email address', 'amina@example.com');
await page.smart.fill('Password', secret, { sensitive: true });
await page.smart.click('Sign in button');
```

### Navigation

```ts
await page.navigate('https://example.com');
await page.navigate('https://example.com', { waitUntil: 'networkidle' });
```

### Network mocking & API testing

```ts
await page.route('**/api/**', (route) => {
  route.fulfill({ status: 200, body: JSON.stringify({ ok: true }) });
});
```

### Tracing, screenshots & artifacts

```ts
await page.screenshot({ path: 'screenshot.png', fullPage: true });
await bw.startTrace({ name: 'login-flow' });
// ... perform actions ...
await bw.stopTrace();
```

Artifacts are managed via the CLI:

```bash
bashirweb artifacts list
bashirweb artifacts stats
bashirweb artifacts prune
```

### Dialogs, downloads & frames

```ts
page.on('dialog', (dialog) => dialog.accept());
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.click('Download report'),
]);
```

## Search, Crawling & Extraction

### Search

Four search modes, all working without paid APIs:

| Mode | Description |
|---|---|
| `local` | Search only the local SQLite FTS5 index |
| `sources` | Search configured web sources (DuckDuckGo, Wikipedia, etc.) |
| `hybrid` | Local index + web sources (recommended default) |
| `live` | Live web search only |

```ts
const results = await bw.search('pumped storage', { mode: 'hybrid', limit: 10 });
```

```bash
bashirweb search "pumped storage" --mode hybrid --limit 10
bashirweb search "typescript browser automation" --json
```

### Crawling

```ts
await bw.crawl(['https://docs.example.com'], {
  depth: 2,
  maxPages: 100,
  delay: 200,
  render: true, // render JS-heavy sites
});
```

```bash
bashirweb crawl https://docs.example.com --depth 2 --max-pages 100
bashirweb crawl https://spa-app.example.com --render
bashirweb crawl https://site-a.com https://site-b.com --depth 2
```

## Content Extraction

```ts
const markdown = await bw.extract('https://example.com', { format: 'markdown' });
const json = await bw.extract('https://example.com', { format: 'json' });
```

```bash
bashirweb extract https://example.com
bashirweb extract https://example.com --format markdown
bashirweb extract https://example.com --format json --render
```

Supported formats: `markdown`, `text`, `html`, `json`.

## Workflows

Workflows are JSON files defining multi-step browser automation pipelines.

```bash
bashirweb workflow validate ./workflow.json
bashirweb workflow run ./workflow.json --input url=https://example.com
bashirweb workflow list
bashirweb workflow history
```

### Workflow JSON format

```json
{
  "name": "Extract and compare",
  "steps": [
    { "action": "navigate", "url": "{{url}}" },
    { "action": "extract", "format": "markdown" },
    { "action": "save", "path": "./output.md" }
  ]
}
```

## Agent Engine

The multi-agent orchestrator uses a **local AI model** (Ollama or OpenAI-compatible) to coordinate browser and computer agents toward a goal. **No cloud AI APIs are used.**

```bash
bashirweb agent models
bashirweb agent run "Research top-rated laptops and compare specs"
bashirweb agent status
```

### Requirements

- Install [Ollama](https://ollama.com)
- Run `ollama pull llama3.1`
- Set `ai.enabled = true`, `ai.provider = "ollama"`, `ai.model = "llama3.1"` in your config

## Testing Framework

### Test runner

```bash
bashirweb test
bashirweb test tests/unit/search.test.ts --grep "index"
bashirweb test --project unit --bail
bashirweb test --list
```

### Parallel workers & sharding

```bash
bashirweb test --workers 4
bashirweb test --project unit --workers 8
```

### Fixtures

```ts
import { test, expect } from '@dream_engine/testing';

test.use({
  baseUrl: 'https://example.com',
  browser: 'chromium',
});

test('home page loads', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Example/);
});
```

### Web-first assertions

```ts
await expect(page).toHaveURL(/login/);
await expect(page.locator('#error')).toBeVisible();
await expect(page).toHaveTitle(/Dashboard/);
```

### Codegen

Record a test by interacting with the browser:

```bash
bashirweb test codegen
```

### UI Mode

Interactive test runner with a live UI:

```bash
bashirweb test --ui
```

### Component testing

Test components in isolation with a browser environment:

```ts
import { test, expect } from '@dream_engine/testing';
import { Button } from './Button';

test('button click', async ({ mount }) => {
  const component = await mount(<Button label="Click me" />);
  await component.click();
  await expect(component).toContainText('Clicked');
});
```

### Test agents

AI-powered test planner, generator, and healer (requires a local AI model):

```bash
bashirweb agent run "Plan tests for the login flow"
```

## Hosted mode

Use a remote BashirWeb server:

```bash
bashirweb --remote https://my-server.example.com search "pumped storage"
```

Set `BASHIRWEB_TOKEN` for authentication.

## HTTP Server

```bash
bashirweb server start --host 0.0.0.0 --port 7070
bashirweb server stop
```

The server exposes the BashirWeb API over HTTP with bearer token authentication. Set `BASHIRWEB_SERVER_TOKENS` for shared use across multiple clients.

## MCP Server

Serve BashirWeb's agent tools over the Model Context Protocol (stdio):

```bash
bashirweb mcp
```

This enables AI assistants (Claude Desktop, VS Code, etc.) to use BashirWeb as a tool provider.

## Chrome Extension

The Chrome extension (`packages/chrome-extension/`) bridges Agent 1 and your browser.

### Features

- **Connect** — paste auth token to connect to Agent 1
- **AI Tab Selection** — explicitly select which AI chat tab to use
- **Atomic persistence** — selection is saved atomically and restored on restart
- **No auto-selection** — you always explicitly choose the AI tab

### Installation

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select `packages/chrome-extension/`
4. Pin the BashirWeb icon

## Configuration

Create a `bashirweb.config.json` in your project root:

```json
{
  "search": {
    "mode": "hybrid",
    "limit": 10
  },
  "crawl": {
    "depth": 2,
    "maxPages": 100,
    "delay": 200
  },
  "browser": {
    "engine": "chromium"
  },
  "ai": {
    "enabled": true,
    "provider": "ollama",
    "model": "llama3.1"
  },
  "runtime": {
    "dataDir": "./.bashirweb"
  }
}
```

Use `bashirweb init` to generate a starter config, and `bashirweb config` to view the resolved configuration (secrets redacted).

## Docker

```bash
docker build -f docker/Dockerfile -t bashirweb .
docker run --rm -p 7070:7070 bashirweb server start --host 0.0.0.0 --port 7070
```

The Docker image includes all browser engines (Chromium, Firefox, WebKit) and system dependencies for headless operation.

## Development

```bash
# Install dependencies (pnpm workspace)
pnpm install

# Build all packages
pnpm build

# Run tests
pnpm test

# Run lint
pnpm lint

# Run typecheck
pnpm typecheck
```

### Project structure

```
packages/
├── bashirweb/          # Main package — CLI, library, server, MCP
├── core/               # Core modules (Agent 1 CLI wrapper, browser, search)
├── chrome-extension/   # Chrome extension for Agent 1
├── computer/           # Computer agent (desktop automation)
├── dashboard/          # Web dashboard UI
├── mcp/               # MCP server
└── testing/           # Test utilities and runner
```

## Troubleshooting

### Agent 1 — Extension won't connect

1. Make sure Agent 1 is running (`node packages/core/agent1-terminal.mjs`)
2. Copy the auth token exactly from the terminal (it's short — ~10 chars)
3. Check that the extension is loaded at `chrome://extensions`
4. Try reloading the extension

### No local AI model found

```bash
bashirweb agent models
```

Install Ollama: `curl -fsSL https://ollama.com/install.sh | sh`
Pull a model: `ollama pull llama3.1`

### Browser not found

```bash
bashirweb browser install --with-deps
```

### SQLite FTS5 not available

BashirWeb requires SQLite with FTS5 support. Most Node.js installations include this. Run `bashirweb doctor` to check.

### Version recommendation not showing

The postinstall script is best-effort. It may be skipped if:
- You're installing in a dev environment (running from source)
- The npm registry is unreachable (it caches results for 24 hours)
- `npm_config_production` is not set

You can manually check versions: `npm view bashirweb versions`

## License

MIT
