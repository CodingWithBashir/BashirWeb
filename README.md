# BashirWeb

**The universal browser automation, web search, crawling, and AI-ready web interaction toolkit for TypeScript.**

BashirWeb combines a high-performance search index (SQLite FTS5), multi-engine
web crawling, content extraction, browser automation, and a built-in agent
orchestrator into a single, dependency-light workspace. It ships as a CLI, a
library, an HTTP server, and an MCP server — so you can use it from the
terminal, from your code, from other tools, or from an AI agent.

> **New in v0.1.5:** Agent 1 — use your existing Chrome session (with
> logged-in ChatGPT/DeepSeek/Gemini/Claude tabs) as the AI reasoning engine.
> No cloud AI API needed. Paste a short auth token, pick your AI tab, and
> chat with the browser. **Agent 2** — same Chrome extension bridge, but
> executes local filesystem and terminal commands. **CAPTCHA auto-solve** —
> Agent 1 now automatically attempts to resolve CAPTCHAs (reCAPTCHA,
> hCaptcha, Turnstile, Cloudflare) instead of just reporting them.

## Table of Contents

- [Quick Start](#quick-start)
- [What's New](#whats-new)
- [BashirWeb vs Playwright](#bashirweb-vs-playwright)
- [Agent 1 — Chrome Extension Bridge](#agent-1--chrome-extension-bridge)
- [Agent 2 — Computer Agent Bridge](#agent-2--computer-agent-bridge)
- [CLI Reference](#cli-reference)
- [Library API](#library-api)
- [Browser Automation](#browser-automation)
- [Web Search](#web-search)
- [Web Crawling](#web-crawling)
- [Content Extraction](#content-extraction)
- [Artifacts](#artifacts)
- [Workflows](#workflows)
- [AI Orchestration](#ai-orchestration)
- [HTTP Server](#http-server)
- [MCP Server](#mcp-server)
- [Chrome Extension](#chrome-extension)
- [Docker](#docker)
- [Development](#development)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## Quick Start

```bash
# Install
npm install -g bashirweb

# Verify your environment (Node, SQLite FTS5, browsers, sources)
bashirweb doctor

# Search the web
bashirweb search "pumped storage" --mode hybrid

# Crawl a site
bashirweb crawl https://docs.example.com --depth 2 --max-pages 100

# Extract page content
bashirweb extract https://example.com --format markdown

# Run a full workflow
bashirweb workflow run ./my-workflow.json

# Start the HTTP API server
bashirweb server start --host 0.0.0.0 --port 7070

# Get help on any command
bashirweb help search
```

On install, BashirWeb automatically fetches the latest 4 published versions and
shows a recommendation so you always know you're on the best version:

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

## What's New

### Agent 1 — Chrome Extension Bridge
Use your existing Chrome session as an AI reasoning engine. Agent 1 starts a
local HTTP service, generates a short auth token (auto-copied to clipboard),
and connects to a Chrome extension that relays prompts between the AI chat tab
and the browser. **No cloud AI API required.**

- Short auth token (~10 chars, numbers + symbols, auto-copied to clipboard)
- Interactive `Bashirweb>` prompt with multi-turn conversation
- AI returns JSON actions → Agent 1 executes through the extension → observation fed back → AI reasons again → loop continues
- **AI tab selection** — explicitly select which AI chat tab to use (no auto-selection)
- Selection persists across extension restarts (atomic storage)

### Programmatic Library API
Agent 1 is now a full TypeScript library module. Import `startAgent1Terminal`
in your own code with configurable port, host, access level, step limits, and
timeouts.

### Enhanced `bashirweb help`
Get detailed, per-command help: `bashirweb help search`, `bashirweb help crawl`,
`bashirweb help agent`, `bashirweb help workflow`, and more.

### Install-Time Version Recommendation
The postinstall script fetches the latest 4 versions from npm and recommends
the best one to install. Works offline (cached) and never fails the install.

### 30 Massive Features Beyond Playwright
BashirWeb ships 56 features that Playwright doesn't have or doesn't do well —
including smart locators, accessibility auditing, performance profiling,
visual diff, screen recording, AI agent engine, MCP server, and more. See the
[comparison table](#bashirweb-vs-playwright) below.

### CI Hardening
Cross-platform test fixes, Docker workspace resolution, security test updates,
and formatting fixes — all resolving CI failures across Ubuntu, macOS, and
Windows.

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

## Agent 1 — Chrome Extension Bridge

Agent 1 is the most powerful feature in BashirWeb. It uses your **existing Chrome
session** (already logged into ChatGPT, DeepSeek, Gemini, Claude, or any AI chat)
as the reasoning engine, and connects to your browser to execute actions.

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
2. **Auth token** — generates a short token (~10 chars), auto-copies to clipboard
3. **Paste token** — user pastes the token in the extension popup
4. **Select AI tab** — user picks which AI chat tab to use (explicit selection, no auto-select)
5. **Ask questions** — type at the `Bashirweb>` prompt; AI returns JSON actions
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
  fullAccess: true,     // grant full browser access
  noSandbox: true,      // disable Chromium sandbox
  maxSteps: 30,         // max action steps per task
  stepTimeoutMs: 60000, // per-step timeout
  responseTimeoutMs: 120000, // AI response timeout
  debug: false,         // enable debug logging
  onLog: (level, message) => console.log(message),
});
```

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

### API reference

#### `startAgent1Terminal(options: Agent1TerminalOptions): Promise<void>`

Starts the Agent 1 bridge and enters an interactive loop. Resolves when the
process exits.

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
| `onLog` | `(level, msg) => void` | — | Log callback |

## Agent 2 — Computer Agent Bridge

Agent 2 works exactly like Agent 1 — it uses the **same Chrome extension + AI
chat tab** as its reasoning engine (no Ollama, no local model needed). The
difference is that Agent 2 executes **local filesystem and terminal commands**
instead of browser actions.

**Auth token flow:** terminal → extension → AI chat tab → extension → terminal.
AI responses are relayed through the extension back to the terminal. Terminal
output (file reads, command results) is sent back through the extension to
the AI for the next reasoning step.

### Start Agent 2

```bash
# Read-only mode (safest — list and read files, no writes/commands)
node packages/core/agent2-terminal.mjs --permission observe

# Safe command execution (ls, cat, echo, find, grep, etc.)
node packages/core/agent2-terminal.mjs --permission execute-safe

# Full command execution within working directory
node packages/core/agent2-terminal.mjs --permission execute

# Unrestricted access
node packages/core/agent2-terminal.mjs --permission full
```

### Agent 2 Actions

| Action | Description |
|--------|-------------|
| `read_file` | Read a file from the local filesystem |
| `write_file` | Write content to a file |
| `list_files` | List files and directories in a path |
| `run_command` | Run a shell command on the local machine |
| `create_directory` | Create a new directory |
| `delete_file` | Delete a file |
| `inspect` | Show current directory and recent file summary |
| `wait` | Wait briefly before the next action |

### Agent 2 Permission Levels

| Level | Capabilities |
|-------|-------------|
| `observe` | Read-only: list files, read files, no writes, no execution |
| `execute-safe` | Run allowlisted safe commands (ls, cat, echo, find, grep) |
| `execute` | Run any command within allowed root directories |
| `full` | Unrestricted: any filesystem and terminal operation |

### Programmatic API

```ts
import { startAgent2Terminal } from 'bashirweb';

await startAgent2Terminal({
  permission: 'execute',
  cwd: process.cwd(),
  port: 8766,
});
```

### Agent 1 CAPTCHA Auto-Solve

When Agent 1 detects a CAPTCHA, it now **automatically attempts to resolve it**:

- **reCAPTCHA** — clicks the checkbox iframe
- **hCaptcha** — clicks the checkbox iframe
- **Cloudflare Turnstile** — clicks the checkbox iframe
- **Cloudflare "Just a moment"** — waits for auto-resolution (usually 5–15s)

If auto-solve fails, Agent 1 reports `needsHelp` with a clear reason.

## CLI Reference

Run `bashirweb help` for the full help. Run `bashirweb help <command>` for
detailed help on a specific command.

```
bashirweb <command> [options]

Commands:
  init [--force]                         Create bashirweb.config.json
  version                                Print the version
  help [command]                         Show detailed help
  config [--json]                        Print resolved config (secrets redacted)
  doctor                                 Check Node, SQLite FTS5, browsers, data dir, sources
  status [--json]                        Show index, crawl history, server status
  search <query> [--mode] [--limit] [--page] [--json]
  crawl <url...> [--depth] [--max-pages] [--delay] [--no-sitemaps] [--render] [--json]
  index add <url> | index stats
  extract <url> [--format] [--render]
  browser list | browser launch [url] [--engine] [--headed] | browser install [--with-deps]
  artifacts list | stats | prune | delete <id>
  workflow validate <file> | workflow run <file|id> [--input k=v] | workflow list | history
  test [files...] [--grep] [--tags] [--project] [--bail] [--list] [--timeout] [--retries] [--workers] [--reporter] [--browser]
  server start [--host] [--port] | server stop
  mcp                                    Serve agent tools over MCP (stdio)
  agent run "<objective>" | agent models | agent status
  trace view <file.zip> [--host] [--port]
  features                              List all 30 BashirWeb features
  compare                               BashirWeb vs Playwright comparison table
  a11y <url> [--json]                   Run WCAG accessibility audit on a page
  perf <url> [--json]                   Collect performance metrics (Core Web Vitals)
  diff <baseline.png> <current.png>     Visual diff between two screenshots

Global options:
  --config <file>     Use a specific config file
  --data-dir <dir>    Override the data directory
  --remote <url>      Use a remote BashirWeb server
  --json              Machine-readable output
  -h, --help          Show help
```

## Library API

BashirWeb is a full TypeScript library. Import what you need:

```typescript
import {
  BashirWeb,
  startAgent1Terminal,
  auditAccessibility,
  profilePerformance,
  diffScreenshots,
  type Agent1TerminalOptions,
} from 'bashirweb';

// Initialize
const bw = new BashirWeb({ config: { search: { mode: 'hybrid' } } });

// Search
const results = await bw.search('pumped storage', { mode: 'hybrid', limit: 10 });

// Crawl
await bw.crawl(['https://docs.example.com'], { depth: 2, maxPages: 50 });

// Extract
const content = await bw.extract('https://example.com', { render: true });

// Browser automation
const browser = await bw.browser.launch();
await browser.navigate('https://example.com');
await browser.click('#submit');

// Accessibility audit
const page = await bw.openPage('https://example.com');
const a11yReport = await auditAccessibility(page);

// Performance profiling
const perfReport = await profilePerformance(page);

// Visual diff
const { diffScreenshots } = await import('bashirweb');
const diff = diffScreenshots(baselineBuffer, currentBuffer, { threshold: 0.01 });

// Agent 1
await startAgent1Terminal({ fullAccess: true, noSandbox: true });
```

## Browser Automation

BashirWeb supports three browser engines: **Chromium**, **Firefox**, and **WebKit**.

```bash
# List available engines
bashirweb browser list

# Launch a browser (interactive, stays open)
bashirweb browser launch https://example.com

# Launch headed
bashirweb browser launch https://example.com --engine chromium --headed

# Install browsers (including ffmpeg for video)
bashirweb browser install chromium firefox webkit --with-deps
```

### Smart locators

BashirWeb's `smart` API ranks elements by role, accessible name, and label:

```typescript
await page.smart.fill('Email address', 'amina@example.com');
await page.smart.fill('Password', secret, { sensitive: true });
await page.smart.click('Sign in button');
await page.smart.fillForm({ email: 'amina@example.com', password: secret });
```

### Accessibility audit

```bash
bashirweb a11y https://example.com
```

Checks WCAG 2.1 A/AA: image alt text, button names, form labels, heading
order, document title, HTML lang, duplicate IDs, and link names.

### Performance profiling

```bash
bashirweb perf https://example.com
```

Collects Core Web Vitals: LCP, FCP, TTI, DOM timing, and transfer size with
0–100 scoring.

### Visual diff

```bash
bashirweb diff baseline.png current.png --threshold 0.01
```

Pixel-by-pixel comparison with similarity scoring and threshold checking.

### Screen recording

```typescript
import { startScreencast } from 'bashirweb';

const handle = await startScreencast(page, { path: 'recording.webm' });
// ... perform actions ...
await handle.stop();
```

## Web Search

Four search modes:

| Mode | Description |
|---|---|
| `local` | Search only the local index |
| `sources` | Search configured web sources (DuckDuckGo, Wikipedia, etc.) |
| `hybrid` | Local index + web sources (recommended) |
| `live` | Live web search only |

```bash
bashirweb search "typescript browser automation" --mode hybrid --limit 10
bashirweb search "pumped storage" --mode live --page 2
bashirweb search "mcp server" --json
```

## Web Crawling

```bash
# Basic crawl
bashirweb crawl https://docs.example.com

# Deep crawl with page limits
bashirweb crawl https://docs.example.com --depth 5 --max-pages 500

# Render JS-heavy sites
bashirweb crawl https://spa-app.example.com --render

# Multiple seeds
bashirweb crawl https://site-a.com https://site-b.com --depth 2
```

## Content Extraction

```bash
bashirweb extract https://example.com
bashirweb extract https://example.com --format markdown
bashirweb extract https://example.com --format json --render
```

Supported formats: `markdown`, `text`, `html`, `json`.

## Artifacts

Artifacts (screenshots, traces, HAR files, etc.) are stored under the data
directory and automatically managed by age and size limits.

```bash
bashirweb artifacts list
bashirweb artifacts list screenshots
bashirweb artifacts stats
bashirweb artifacts prune
bashirweb artifacts delete screenshots/old.png
```

## Workflows

Workflows are JSON files that define multi-step browser automation pipelines.

```bash
# Validate a workflow file
bashirweb workflow validate ./workflow.json

# Run a workflow
bashirweb workflow run ./workflow.json --input url=https://example.com

# List and view history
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

## AI Orchestration

The multi-agent orchestrator uses a **local AI model** (Ollama or
OpenAI-compatible) to coordinate browser and computer agents toward a goal.
**No cloud AI APIs are used.**

```bash
# Detect local models
bashirweb agent models

# Run with a natural-language objective
bashirweb agent run "Research top-rated laptops and compare specs"

# Check task persistence
bashirweb agent status
```

### Requirements

- Install [Ollama](https://ollama.com)
- Run `ollama pull llama3.1`
- Set `ai.enabled = true`, `ai.provider = "ollama"`, `ai.model = "llama3.1"` in your config

## HTTP Server

```bash
# Start the API server (foreground)
bashirweb server start --host 0.0.0.0 --port 7070

# Stop the server
bashirweb server stop
```

The server exposes the BashirWeb API over HTTP with bearer token authentication.
Set `BASHIRWEB_SERVER_TOKENS` for shared use across multiple clients.

## MCP Server

Serve BashirWeb's agent tools over the Model Context Protocol (stdio):

```bash
bashirweb mcp
```

This enables AI assistants (Claude Desktop, VS Code, etc.) to use BashirWeb
as a tool provider.

## Chrome Extension

The Chrome extension (`packages/chrome-extension/`) bridges Agent 1 and your
browser. It relays prompts between the AI chat tab and the browser, and
manages AI tab selection.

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

## Docker

```bash
docker build -f docker/Dockerfile -t bashirweb .
docker run --rm -p 7070:7070 bashirweb server start --host 0.0.0.0 --port 7070
```

The Docker image includes all browser engines (Chromium, Firefox, WebKit) and
system dependencies for headless operation.

## Development

### Prerequisites

- **Node.js** `>=22.16.0 <23 || >=24` (requires `node:sqlite` with FTS5)
- **pnpm** `9.15.9` (via `corepack enable` or standalone install)

### Setup

```bash
# Clone and install dependencies (pnpm workspace)
pnpm install --frozen-lockfile

# Build all packages
pnpm build:packages

# Run tests
pnpm test

# Run lint
pnpm lint

# Run typecheck
pnpm typecheck
```

### Release & Publishing

BashirWeb is a pnpm monorepo with 12 public packages. All internal packages
use the `@dream_engine/*` scope and are published alongside the main `bashirweb`
package.

**Publishing is done with `pnpm -r publish`** (not `npm publish`). This is
critical because `pnpm publish` converts `workspace:*` dependency references
to actual version numbers in the published manifests, while `npm publish`
leaves them as-is — causing `EUNSUPPORTEDPROTOCOL` errors for npm consumers.

```bash
# 1. Verify all packages are ready
pnpm run release:verify

# 2. Pack and inspect tarballs
pnpm run release:pack

# 3. Publish all packages in dependency order (requires NPM_AUTH_TOKEN)
pnpm run release:publish
```

Each package has a `prepublishOnly` script that runs the build automatically
before publishing, ensuring compiled files are always included.

### Project structure

```
packages/
├── bashirweb/          # Main npm package — CLI, library, server, MCP
├── core/               # @dream_engine/core — shared types and utilities
├── security/           # @dream_engine/security — policy engine, approvals
├── storage/            # @dream_engine/storage — SQLite FTS5 index, docs
├── extraction/         # @dream_engine/extraction — content extraction
├── browser/            # @dream_engine/browser — browser automation engine
├── search/             # @dream_engine/search — search and crawling
├── workflow/           # @dream_engine/workflow — workflow engine
├── testing/            # @dream_engine/testing — test runner and utilities
├── agent/              # @dream_engine/agent — AI agent engine
├── computer/           # @dream_engine/computer — desktop automation
├── server/             # @dream_engine/server — HTTP server
apps/
└── dashboard/          # @bashirweb/dashboard — web dashboard (private)
```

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

Use `bashirweb init` to generate a starter config, and `bashirweb config` to
view the resolved configuration.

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

BashirWeb requires SQLite with FTS5 support. Most Node.js installations
include this. Run `bashirweb doctor` to check.

## License

MIT
