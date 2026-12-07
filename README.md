# BashirWeb

**The universal browser automation, web search, crawling, and AI-ready web interaction toolkit for TypeScript.**

BashirWeb combines a high-performance search index (SQLite FTS5), multi-engine
web crawling, content extraction, browser automation, and a built-in agent
orchestrator into a single, dependency-light workspace. It ships as a CLI, a
library, an HTTP server, and an MCP server — so you can use it from the
terminal, from your code, from other tools, or from an AI agent.

> **New:** Agent 1 — use your existing Chrome session (with logged-in
> ChatGPT/DeepSeek/Gemini/Claude tabs) as the AI reasoning engine. No cloud
> AI API needed. Paste a short auth token, pick your AI tab, and chat with
> the browser.

## Table of Contents

- [Quick Start](#quick-start)
- [What's New](#whats-new)
- [Agent 1 — Chrome Extension Bridge](#agent-1--chrome-extension-bridge)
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

### CI Hardening
Cross-platform test fixes, Docker workspace resolution, security test updates,
and formatting fixes — all resolving CI failures across Ubuntu, macOS, and
Windows.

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

Global options:
  --config <file>     Use a specific config file
  --data-dir <dir>    Override the data directory
  --remote <url>      Use a remote BashirWeb server
  --json              Machine-readable output
  -h, --help          Show help
```

### Detailed command help

| Command | Description |
|---|---|
| `bashirweb help search` | Search options, modes, and examples |
| `bashirweb help crawl` | Crawl depth, page limits, delays, rendering |
| `bashirweb help extract` | Output formats and rendering |
| `bashirweb help browser` | Browser engines, launch, and installation |
| `bashirweb help workflow` | Validate, run, list, and history |
| `bashirweb help agent` | Orchestrator usage and local model detection |
| `bashirweb help server` | HTTP API server management |
| `bashirweb help test` | Test runner options |
| `bashirweb help artifacts` | Artifact management |

## Library API

BashirWeb is a full TypeScript library. Import what you need:

```typescript
import {
  BashirWeb,
  startAgent1Terminal,
  type Agent1TerminalOptions,
  type Agent1TaskResult,
} from 'bashirweb';

// Initialize
const bw = new BashirWeb({ config: { search: { mode: 'hybrid' } } });

// Search
const results = await bw.search('pumped storage', { mode: 'hybrid', limit: 10 });

// Crawl
await bw.crawl(['https://docs.example.com'], { depth: 2, maxPages: 50 });

// Extract
const content = await bw.extract('https://example.com', { format: 'markdown' });

// Browser automation
const browser = await bw.browser.launch();
await browser.navigate('https://example.com');
await browser.click('#submit');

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
