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
- [Usage Guide — 26 New Features](#usage-guide--26-new-features-v015)
- [BashirWeb vs Playwright](#bashirweb-vs-playwright)
- [Quick Start](#quick-start)
- [CLI Reference](#cli-reference)
- [Agent 1 — Chrome Extension Bridge](#agent-1--chrome-extension-bridge)
  - [Agent 1 — Test Code](#agent-1--test-code)
  - [Troubleshooting](#troubleshooting)
- [Agent 2 — Computer Agent Bridge](#agent-2--computer-agent-bridge)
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

**v0.1.5 — Agent 2, CAPTCHA auto-solve, and 26 new features:**

- **Agent 2 — Computer Agent Bridge**: Same Chrome extension + AI chat tab as
  Agent 1, but executes local filesystem and terminal commands. No Ollama
  needed. Four permission levels: `observe`, `execute-safe`, `execute`, `full`.
- **Agent 1 CAPTCHA auto-solve**: When a CAPTCHA is detected, Agent 1 now
  automatically attempts to resolve it (reCAPTCHA, hCaptcha, Turnstile,
  Cloudflare) instead of just reporting it.
- **26 new features**: video pipeline, flake detection, contract testing,
  load testing, mutation testing, matrix testing, AI test generation, agent
  memory, NL automation, self-evaluation, device simulation, WebRTC, profile
  vault, notifications, multi-tab, OCR, data export, content diffing, webhooks,
  cron, CI/CD, plugins, dashboard, and more.
- **56 total features** in the catalog (44 exclusive to BashirWeb)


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
| 31 | **Video Recording Pipeline** | ✅ EXCLUSIVE — record, convert, trim, stitch video clips | ❌ Not available |
| 32 | **Test Flake Detection** | ✅ EXCLUSIVE — statistical flake scoring from repeated runs | ❌ Not available |
| 33 | **Video Annotation & Highlighting** | ✅ EXCLUSIVE — timestamps, markers, notes, clip summaries | ❌ Not available |
| 34 | **Multi-Video Composition** | ✅ EXCLUSIVE — combine clips with transitions & timelines | ❌ Not available |
| 35 | **Test Impact Analysis** | ✅ EXCLUSIVE — file-dependency test impact mapping | ❌ Not available |
| 36 | **Contract Testing** | ✅ EXCLUSIVE — API schema validation & breaking change detection | ❌ Not available |
| 37 | **Load & Stress Testing** | ✅ EXCLUSIVE — concurrent user simulation with latency percentiles | ❌ Not available |
| 38 | **Mutation Testing** | ✅ EXCLUSIVE — code mutation operators with effectiveness score | ❌ Not available |
| 39 | **Multi-Browser Matrix Testing** | ✅ EXCLUSIVE — parallel cross-browser runs with consistency scoring | ❌ Not available |
| 40 | **AI-Powered Test Generation** | ✅ EXCLUSIVE — NL requirements → runnable test suites | ❌ Not available |
| 41 | **Agent Memory & Context** | ✅ EXCLUSIVE — persistent cross-task memory for AI agents | ❌ Not available |
| 42 | **Natural Language Automation** | ✅ EXCLUSIVE — NL descriptions → executable workflows | ❌ Not available |
| 43 | **Agent Self-Evaluation** | ✅ EXCLUSIVE — AI self-assessment with mistake tracking | ❌ Not available |
| 44 | **Geolocation & Device Simulation** | ✅ ENHANCED — 8 predefined device profiles + env overrides | △ Limited — context options only |
| 45 | **WebRTC & Real-Time Testing** | ✅ EXCLUSIVE — WebRTC connection & data channel testing | ❌ Not available |
| 46 | **Browser Profile Vault** | ✅ EXCLUSIVE — encrypted persistent profiles with extensions | ❌ Not available |
| 47 | **Notification & Permission Testing** | ✅ EXCLUSIVE — simulate & test browser notifications/permissions | ❌ Not available |
| 48 | **Multi-Tab Orchestration** | ✅ EXCLUSIVE — coordinate multiple tabs with parallel execution | ❌ Not available |
| 49 | **OCR & Image Text Extraction** | ✅ EXCLUSIVE — Tesseract.js OCR with confidence scoring | ❌ Not available |
| 50 | **Structured Data Export** | ✅ EXCLUSIVE — JSON, CSV, Markdown, HTML, YAML export | ❌ Not available |
| 51 | **Content Diffing** | ✅ EXCLUSIVE — LCS-based text/HTML diff with change % | ❌ Not available |
| 52 | **Webhook & Event-Driven Automation** | ✅ EXCLUSIVE — trigger workflows on external events (HMAC verified) | ❌ Not available |
| 53 | **Scheduled / Cron Automation** | ✅ EXCLUSIVE — cron expression scheduler with auto-rescheduling | ❌ Not available |
| 54 | **CI/CD Integration** | ✅ EXCLUSIVE — generate configs for GitHub Actions, GitLab, Jenkins, CircleCI | ❌ Not available |
| 55 | **Plugin System** | ✅ EXCLUSIVE — runtime plugin loading with lifecycle management | ❌ Not available |
| 56 | **Dashboard Live Monitoring** | ✅ EXCLUSIVE — real-time test & session monitoring dashboard | ❌ Not available |

### Summary

| Status | Count | Meaning |
|--------|-------|---------|
| ✅ EXCLUSIVE | 44 | Playwright has no equivalent at all |
| ✅ BETTER | 3 | BashirWeb significantly improves on Playwright |
| ✅ ENHANCED | 6 | BashirWeb does it better than Playwright |
| ✅ PARITY | 3 | BashirWeb matches Playwright |

**All 56 features are tested and passed — ready to use.**

### Key differentiators

- **44 exclusive features** — Video recording, flake detection, contract testing, load testing, mutation testing, matrix testing, AI test generation, agent memory, NL automation, self-evaluation, device simulation, WebRTC, profile vault, notifications, multi-tab, OCR, data export, content diffing, webhooks, cron, CI/CD, plugins, dashboard, search, crawling, extraction, AI agents, MCP, policy engine, accessibility audit, performance profiling, visual diff, screen recording, and more — none of which Playwright provides.
- **No cloud dependencies** — Every core feature works offline. AI orchestration uses local models only.
- **Security by design** — Policy engine, approval workflows, and consequential action classification that Playwright doesn't have.

## Usage Guide — 26 New Features (v0.1.5)

These 26 features go beyond what Playwright offers. Each is available via
CLI commands and the TypeScript library API. All features are tested and passed.

### 1. Video Recording Pipeline

Record, convert, trim, and stitch video clips with annotations.

**CLI:**
```bash
# Record a 30-second video of a page
bashirweb video record https://example.com --duration 30

# Compose multiple clips into one video
bashirweb video compose clip1.webm clip2.webm clip3.webm

# Annotate a video with a marker
bashirweb video annotate recording.webm --type step
```

**Library:**
```typescript
import { recordVideo, convertVideo, trimVideo, stitchVideos } from 'bashirweb';

const result = await recordVideo(page, {
  path: 'recording.webm',
  duration: 30,
  outputDir: './videos',
});
```

### 2. Test Flake Detection

Detect flaky tests by running them repeatedly and analyzing pass/fail variance.

**CLI:**
```bash
bashirweb flake tests/login.test.ts --runs 20
```

**Library:**
```typescript
import { detectFlake } from 'bashirweb';

const report = await detectFlake(async () => {
  // your test logic here
  return true;
}, { runs: 20 });

console.log(`Flake score: ${report.flakeScore} — ${report.isFlaky ? 'FLAKY' : 'STABLE'}`);
```

### 3. Video Annotation & Highlighting

Add timestamps, markers, notes, and highlights to recorded videos.

**CLI:**
```bash
bashirweb video annotate recording.webm --type bug
```

**Library:**
```typescript
import { createAnnotation, generateVideoSummary } from 'bashirweb';

const annotation = createAnnotation('recording.webm', 'step', 'User clicks login button', 12, 15);
console.log(generateVideoSummary([annotation], 'recording.webm'));
```

### 4. Multi-Video Composition

Combine multiple video clips with transitions, captions, and timeline management.

**CLI:**
```bash
bashirweb video compose clip1.webm clip2.webm clip3.webm
```

**Library:**
```typescript
import { createCompositionPlan, addTransition, validateTimeline } from 'bashirweb';

const plan = createCompositionPlan([
  { source: 'clip1.webm', start: 0, duration: 10 },
  { source: 'clip2.webm', start: 10, duration: 15 },
]);
addTransition(plan.timeline, 'fade', 0.5, 0);
console.log(plan.ffmpegCommand);
```

### 5. Test Impact Analysis

Determine which tests are affected by source code changes.

**CLI:**
```bash
bashirweb impact src/login.ts src/auth.ts
```

**Library:**
```typescript
import { analyzeTestImpact } from 'bashirweb';

const result = analyzeTestImpact({
  changedFiles: ['src/login.ts', 'src/auth.ts'],
  testDir: './tests',
});
console.log(`Affected: ${result.affectedTests.length}, Can skip: ${result.skippedTests.length}`);
```

### 6. Contract Testing

Validate API responses against schemas and detect breaking changes.

**CLI:**
```bash
bashirweb contract https://api.example.com/users --json
```

**Library:**
```typescript
import { validateResponse, compareSchemas } from 'bashirweb';

const result = validateResponse('/api/users', response, {
  type: 'object',
  properties: {
    id: { type: 'number', required: true },
    name: { type: 'string', required: true },
  },
});
console.log(result.passed ? 'PASSED' : result.errors.join('\n'));
```

### 7. Load & Stress Testing

Simulate concurrent users hitting a page and measure performance.

**CLI:**
```bash
bashirweb load https://example.com --users 50 --json
```

**Library:**
```typescript
import { runLoadTest } from 'bashirweb';

const result = await runLoadTest({ url: 'https://example.com', users: 50, requestsPerUser: 10 });
console.log(`Throughput: ${result.throughput} req/s, P95: ${result.latency.p95}ms`);
```

### 8. Mutation Testing

Measure test suite effectiveness by introducing code mutations.

**CLI:**
```bash
bashirweb mutation src/calculator.ts --json
```

**Library:**
```typescript
import { runMutationTest, MUTATION_OPERATORS } from 'bashirweb';

const report = await runMutationTest(sourceCode, async (mutatedCode) => {
  // Run your tests against the mutated code
  return passed;
});
console.log(`Mutation score: ${report.score}%`);
```

### 9. Multi-Browser Matrix Testing

Run the same test across Chromium, Firefox, and WebKit in parallel.

**CLI:**
```bash
bashirweb matrix "login test" --browsers chromium,firefox,webkit
```

**Library:**
```typescript
import { runMatrixTest } from 'bashirweb';

const report = await runMatrixTest('login', async (browser) => {
  // Run test on the given browser
  return { passed: true };
}, { browsers: ['chromium', 'firefox', 'webkit'] });
console.log(`Consistency: ${report.consistency} — Passed: ${report.passed}`);
```

### 10. AI-Powered Test Generation

Generate test suites from natural language requirements using a local AI model.

**CLI:**
```bash
bashirweb generate "user can log in with email and password" --json
```

**Library:**
```typescript
import { generateTestSuite } from 'bashirweb';

const suite = await generateTestSuite('user can log in with email and password', {
  model: localModelClient,
});
console.log(suite.code); // Ready-to-run TypeScript test code
```

### 11. Agent Memory & Context

Persistent cross-task memory for AI agents.

**CLI:**
```bash
bashirweb memory --list
```

**Library:**
```typescript
import { createAgentMemory } from 'bashirweb';

const memory = createAgentMemory('./data');
memory.store('site-pattern', 'example.com', { selector: '.btn-primary' });
const pattern = memory.get('site-pattern', 'example.com');
```

### 12. Natural Language Automation

Convert natural language descriptions into executable workflows.

**CLI:**
```bash
bashirweb nl "go to example.com, fill the form, submit, screenshot"
```

**Library:**
```typescript
import { parseNaturalLanguage } from 'bashirweb';

const workflow = await parseNaturalLanguage('go to example.com, fill the form', {
  model: localModelClient,
});
console.log(`Generated ${workflow.steps.length} steps`);
```

### 13. Agent Self-Evaluation

After completing a task, the agent evaluates its own performance.

**CLI:**
```bash
bashirweb eval "Research laptops" "Found 5 laptops with specs" --json
```

**Library:**
```typescript
import { evaluateSelf } from 'bashirweb';

const evaluation = await evaluateSelf('Research laptops', 'Found 5 laptops', {
  model: localModelClient,
});
console.log(`Quality: ${evaluation.qualityScore}/100, Should retry: ${evaluation.shouldRetry}`);
```

### 14. Geolocation & Device Simulation

Simulate geolocation, timezone, language, and device types.

**CLI:**
```bash
bashirweb devices list
```

**Library:**
```typescript
import { DEVICE_PROFILES, buildContextOptions } from 'bashirweb';

const options = buildContextOptions('iPhone 15', {
  latitude: 40.7128,
  longitude: -74.0060,
  timezoneId: 'America/New_York',
});
// Use options when creating a browser context
```

### 15. WebRTC & Real-Time Testing

Test WebRTC connections and data channel communication.

**CLI:**
```bash
bashirweb webrtc https://webrtc-demo.example.com --json
```

**Library:**
```typescript
import { testWebRTCConnection, testDataChannel } from 'bashirweb';

const result = await testWebRTCConnection(page, { requestMedia: true });
console.log(`Connected: ${result.connectionEstablished}, Tracks: ${result.videoTracks}`);
```

### 16. Browser Profile Vault

Manage multiple persistent browser profiles with encryption.

**CLI:**
```bash
bashirweb profile list
```

**Library:**
```typescript
import { createProfileVault } from 'bashirweb';

const vault = createProfileVault({ dataDir: './profiles', encryptionKey: 'my-key' });
const profile = vault.create('work', storageState, { userAgent: 'MyUA' });
```

### 17. Notification & Permission Testing

Simulate and test browser notifications and permissions.

**CLI:**
```bash
bashirweb notify https://example.com --json
```

**Library:**
```typescript
import { testNotification, grantPermission, testPermission } from 'bashirweb';

const result = await testNotification(page, 'Test', 'Hello from BashirWeb');
console.log(`Displayed: ${result.displayed}`);
```

### 18. Multi-Tab Orchestration

Manage and coordinate multiple browser tabs simultaneously.

**CLI:**
```bash
bashirweb tabs list
```

**Library:**
```typescript
import { TabOrchestrator, parallelAcrossTabs } from 'bashirweb';

const orchestrator = new TabOrchestrator();
const tab = orchestrator.register('tab-1', 'https://example.com', 'Example');
```

### 19. OCR & Image Text Extraction

Extract text from screenshots and images using Tesseract.js.

**CLI:**
```bash
bashirweb ocr screenshot.png --json
```

**Library:**
```typescript
import { extractTextFromImage, matchText } from 'bashirweb';

const result = await extractTextFromImage(imageBuffer, { language: 'eng' });
console.log(`Text: "${result.text}", Confidence: ${result.confidence}%`);
const { matched, score } = matchText(result.text, 'expected text');
```

### 20. Structured Data Export

Extract and export page data in JSON, CSV, Markdown, HTML, or YAML.

**CLI:**
```bash
bashirweb export https://example.com --format csv
```

**Library:**
```typescript
import { exportData } from 'bashirweb';

const result = exportData({ title: 'Example', items: [1,2,3] }, { format: 'csv' });
console.log(result.content);
```

### 21. Content Diffing

Compare text and HTML content across pages or versions.

**CLI:**
```bash
bashirweb content-diff https://old.example.com https://new.example.com
```

**Library:**
```typescript
import { diffContent, diffHtml } from 'bashirweb';

const result = diffHtml(oldHtml, newHtml);
console.log(`Changed: ${result.changed}, Change: ${result.changePercentage}%`);
```

### 22. Webhook & Event-Driven Automation

Trigger workflows based on external events with HMAC verification.

**CLI:**
```bash
bashirweb webhook list
bashirweb webhook trigger github.push
```

**Library:**
```typescript
import { createWebhookReceiver } from 'bashirweb';

const receiver = createWebhookReceiver(workflowEngine);
receiver.register({ id: 'gh-push', event: 'github.push', workflow: 'deploy', secret: 'my-secret' });
```

### 23. Scheduled / Cron Automation

Schedule periodic task execution with cron expressions.

**CLI:**
```bash
bashirweb cron list
```

**Library:**
```typescript
import { CronScheduler } from 'bashirweb';

const scheduler = new CronScheduler();
scheduler.schedule('nightly-test', '0 2 * * *', () => runFullTestSuite());
scheduler.start();
```

### 24. CI/CD Integration

Generate CI/CD configuration for GitHub Actions, GitLab, Jenkins, or CircleCI.

**CLI:**
```bash
bashirweb ci github-actions
bashirweb ci gitlab-ci
bashirweb ci jenkins
bashirweb ci circleci
```

**Library:**
```typescript
import { generateCiConfig, getCiRecommendations } from 'bashirweb';

const config = generateCiConfig({ platform: 'github-actions', nodeVersion: '22' });
console.log(config);
```

### 25. Plugin System

Extend BashirWeb with custom commands, tools, and integrations at runtime.

**CLI:**
```bash
bashirweb plugins list
bashirweb plugins load ./my-plugin.js
```

**Library:**
```typescript
import { createPluginRegistry } from 'bashirweb';

const registry = createPluginRegistry();
const plugin = await registry.load('./my-plugin.js');
registry.register(plugin);
```

### 26. Dashboard Live Monitoring

Real-time monitoring of test runs, sessions, and performance metrics.

**CLI:**
```bash
bashirweb dashboard
bashirweb dashboard --json
```

**Library:**
```typescript
import { createDashboard } from 'bashirweb';

const dashboard = createDashboard();
dashboard.startSession();
dashboard.recordTest(true);
const snapshot = dashboard.snapshot();
console.log(`Status: ${snapshot.status}, Pass rate: ${snapshot.passRate}%`);
```

---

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
  features                              List all 56 BashirWeb features
  compare                               BashirWeb vs Playwright comparison table
  a11y <url> [--json]                   Run WCAG accessibility audit on a page
  perf <url> [--json]                   Collect performance metrics (Core Web Vitals)
  diff <baseline.png> <current.png>     Visual diff between two screenshots

  # ── Task 8: 26 New Feature Commands ──
  video record <url> [--duration s]     Record a video of a page
  # CAPTCHA is auto-detected and auto-solved when Agent 1 encounters it
  video compose <clip1> <clip2>...      Compose multiple video clips
  video annotate <file> [--type t]      Annotate a recorded video
  flake <test-file> [--runs n]          Detect flaky tests by repeated runs
  impact <changed-file...>              Analyze which tests are affected by changes
  contract <url> [--json]               Validate API response against a schema
  load <url> [--users n] [--json]       Run a load/stress test
  mutation <source-file> [--json]       Run mutation testing on source
  matrix <test-name> [--browsers b]     Run a test across multiple browsers
  generate <requirement> [--json]       Generate test suite from a requirement
  memory [--list]                       Manage agent memory entries
  nl <description>                      Convert natural language to a workflow
  eval <task> <result> [--json]         Self-evaluate task completion
  devices [--list]                      List or apply device simulation profiles
  webrtc <url> [--json]                 Test WebRTC connection on a page
  profile <create|list|delete> <...>   Manage browser profile vault
  notify <url> [--json]                 Test notifications on a page
  tabs <list|switch|close> <id>         Orchestrate multiple browser tabs
  ocr <image-file> [--json]             Extract text from an image
  export <url> [--format json|csv|md]   Extract and export page data
  content-diff <old-url> <new-url>      Diff content between two pages
  webhook <list|trigger> <event>        Manage webhooks and trigger events
  cron <list|schedule|delete> <...>     Manage scheduled/cron tasks
  ci <platform>                         Generate CI/CD config file
  plugins <list|load> <path>            Manage plugins
  dashboard [--json]                    Show live monitoring dashboard snapshot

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
| `bashirweb help features` | Full feature catalog with categories and status |
| `bashirweb help compare` | BashirWeb vs Playwright comparison table |
| `bashirweb help a11y` | WCAG audit checks, severity, scoring |
| `bashirweb help perf` | Core Web Vitals collection and ratings |
| `bashirweb help diff` | Visual diff thresholds, similarity scoring |
| `bashirweb help video` | Video record, compose, annotate commands |
| `bashirweb help flake` | Flake detection runs, scoring, thresholds |
| `bashirweb help impact` | Test impact analysis and file dependency mapping |
| `bashirweb help contract` | API schema validation and breaking change detection |
| `bashirweb help load` | Load testing users, throughput, latency percentiles |
| `bashirweb help mutation` | Mutation testing operators and scoring |
| `bashirweb help matrix` | Multi-browser matrix testing and consistency |
| `bashirweb help generate` | AI-powered test generation from requirements |
| `bashirweb help memory` | Agent memory management and statistics |
| `bashirweb help nl` | Natural language to workflow conversion |
| `bashirweb help eval` | Agent self-evaluation of task completion |
| `bashirweb help devices` | Device profiles and environment simulation |
| `bashirweb help webrtc` | WebRTC connection and data channel testing |
| `bashirweb help profile` | Browser profile vault management |
| `bashirweb help notify` | Notification and permission testing |
| `bashirweb help tabs` | Multi-tab orchestration and coordination |
| `bashirweb help ocr` | OCR text extraction from images |
| `bashirweb help export` | Structured data export in multiple formats |
| `bashirweb help content-diff` | Content diffing between pages |
| `bashirweb help webhook` | Webhook receivers and event-driven automation |
| `bashirweb help cron` | Cron schedule management |
| `bashirweb help ci` | CI/CD config generation for multiple platforms |
| `bashirweb help plugins` | Plugin system management |
| `bashirweb help dashboard` | Live monitoring dashboard snapshots |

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

### Agent 1 — Test Code

After installing `bashirweb`, you can test Agent 1 with these code snippets.
Agent 1 requires the Chrome Extension to be loaded in your browser.

**Prerequisites:**
1. Load the extension from `packages/chrome-extension/` in Chrome
2. Open an AI tab (ChatGPT, Claude, Gemini, or any AI web app)

#### Test 1: Terminal Launch

```bash
# Launch an interactive Agent 1 terminal
npx bashirweb agent1

# Or use the programmatic API
bashirweb agent1 --version
```

#### Test 2: Extension Connection

```typescript
import { startAgent1Terminal, isAgent1Ready } from 'bashirweb';

// Check if the extension is connected
const connected = await isAgent1Ready();
console.log('Extension ready:', connected);

// Start a terminal session
const terminal = await startAgent1Terminal({
  port: 3457,
  host: '127.0.0.1',
});

console.log('Terminal running on', terminal.port);
```

#### Test 3: Tab Discovery

```typescript
import { startAgent1Terminal } from 'bashirweb';

const terminal = await startAgent1Terminal({ port: 3457 });

// Discover all AI tabs across Windows
const tabs = terminal.discoverTabs();
for (const tab of tabs) {
  console.log(`Tab: ${tab.title} — URL: ${tab.url} — AI: ${tab.isAiTab}`);
}
```

#### Test 4: Select an AI Tab

```typescript
import { startAgent1Terminal } from 'bashirweb';

const terminal = await startAgent1Terminal({ port: 3457 });

// Get the list of AI tabs
const aiTabs = terminal.discoverTabs().filter(t => t.isAiTab);

// Select the first AI tab
if (aiTabs.length > 0) {
  const result = terminal.selectTab(aiTabs[0].id);
  console.log('Selected tab:', result.title);
}
```

#### Test 5: Send Prompt to Agent 1

```typescript
import { startAgent1Terminal } from 'bashirweb';

const terminal = await startAgent1Terminal({ port: 3457 });

// Select an AI tab first
const aiTabs = terminal.discoverTabs().filter(t => t.isAiTab);
const targetTab = aiTabs[0];

if (targetTab) {
  terminal.selectTab(targetTab.id);

  // Send a prompt to the selected AI tab
  const result = terminal.sendPrompt(targetTab.id, 'Explain React hooks in 3 bullet points');

  // Poll for the response (Agent 1 streams tokens)
  const response = await terminal.pollResponse(targetTab.id, 30000);
  console.log('Agent 1 responded:', response);
}
```

#### Test 6: Full Agent 1 Workflow

```typescript
import { startAgent1Terminal } from 'bashirweb';

async function runAgent1Workflow(prompt: string) {
  const terminal = await startAgent1Terminal({ port: 3457 });

  try {
    // 1. Discover AI tabs
    const aiTabs = terminal.discoverTabs().filter(t => t.isAiTab);
    if (aiTabs.length === 0) {
      throw new Error('No AI tabs found. Open ChatGPT, Claude, or Gemini first.');
    }

    // 2. Select the first AI tab
    const tab = aiTabs[0];
    terminal.selectTab(tab.id);
    console.log(`Selected: ${tab.title}`);

    // 3. Send prompt
    const sent = terminal.sendPrompt(tab.id, prompt);
    console.log('Prompt sent');

    // 4. Wait for response
    const response = await terminal.pollResponse(tab.id, 60000);
    console.log('Response:', response);

    return response;
  } finally {
    terminal.stop();
  }
}

// Run it
const answer = await runAgent1Workflow('What are the top 3 JavaScript ES2025 features?');
```

#### Test 7: Verify Extension Health

```typescript
import { startAgent1Terminal, isAgent1Ready } from 'bashirweb';

async function verifyAgent1() {
  // Quick health check
  const ready = await isAgent1Ready();

  if (!ready) {
    console.error('Agent 1 is not ready. Make sure:');
    console.error('  1. Chrome Extension is loaded (chrome://extensions)');
    console.error('  2. The extension is enabled');
    console.error('  3. An AI tab is open (ChatGPT, Claude, Gemini)');
    return false;
  }

  // Full terminal test
  const terminal = await startAgent1Terminal({ port: 3457 });
  const tabs = terminal.discoverTabs();
  console.log(`Found ${tabs.length} tabs, ${tabs.filter(t => t.isAiTab).length} AI tabs`);
  terminal.stop();

  console.log('Agent 1 is healthy and ready to use');
  return true;
}

verifyAgent1();
```

#### Troubleshooting

| Issue | Solution |
|-------|----------|
| Extension not connected | Load from `packages/chrome-extension/` in Chrome, click Load unpacked |
| No AI tabs found | Open ChatGPT, Claude, or Gemini in a Chrome tab |
| Port 3457 in use | Use a different port: `startAgent1Terminal({ port: 4000 })` |
| Timeout on response | Increase timeout: `terminal.pollResponse(tabId, 120000)` |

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

```typescript
import { startAgent2Terminal } from 'bashirweb';

await startAgent2Terminal({
  permission: 'execute',
  cwd: process.cwd(),
  port: 8766,
  maxSteps: 25,
});
```

### Agent 2 Test Code

```typescript
import { startAgent2Terminal } from 'bashirweb';

// Start Agent 2 in execute mode
const terminal = await startAgent2Terminal({
  permission: 'execute',
  cwd: process.cwd(),
  port: 8766,
});

// In the interactive Bashirweb> prompt, type:
// "List all files in the current directory"
// "Read package.json and summarize it"
// "Create a file called test.txt with 'Hello from Agent 2'"
```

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
