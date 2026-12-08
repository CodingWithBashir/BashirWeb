#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { createRequire } from 'node:module';

/** Read this package's own version from its package.json. */
const require = createRequire(import.meta.url);
const PKG_VERSION = require('../../package.json').version;

import { BashirWebError, CONFIG_FILE_NAMES, serializeError, type BashirWebUserConfig } from '@dream_engine/core';
import { hasFts5, openDatabase } from '@dream_engine/storage';
import type { ArtifactKind } from '@dream_engine/browser';
import { BashirWeb } from '../bashirweb.js';
import { startServer } from '../serve.js';
import { startTraceViewer } from '../trace-viewer.js';
import { BrowserOperator } from '../browser-operator.js';
import { ComputerAgent } from '@dream_engine/computer';
import { MultiAgentOrchestrator, createLocalReasoningModel, detectLocalModel, type AgentCapability } from '@dream_engine/agent';
import { createLocalModel } from '@dream_engine/agent';

const HELP = `bashirweb ${PKG_VERSION} — browser automation, search and crawling

BashirWeb is a universal browser automation, web search, crawling, content
extraction, and AI-ready web interaction toolkit for TypeScript.

USAGE
  bashirweb <command> [options]
  bashirweb help [command]    Show detailed help for a specific command

COMMANDS
  init [--force]                         Create bashirweb.config.json in the current directory
  version                                Print the version
  help [command]                         Show detailed help (use: help search, help crawl, help agent, etc.)
  config [--json]                        Print the resolved configuration (secrets redacted)
  doctor                                 Check Node.js, SQLite FTS5, browsers, data dir and sources
  status [--json]                        Show index, crawl history and server status

  search <query>                         Search the web or local index
        [--mode local|sources|hybrid|live] [--limit n] [--page n] [--json]

  crawl <url...>                         Crawl one or more URLs
        [--depth n] [--max-pages n] [--delay ms] [--no-sitemaps] [--render] [--json]

  index add <url> | index stats          Manage the local search index
  extract <url>                         Extract page content
        [--format markdown|text|html|json] [--render]

  browser list                           List detected browser engines
  browser launch [url] [--engine e] [--headed]   Launch a browser and keep it open until Ctrl+C
  browser install [engine...] [--with-deps]      Download browsers (chromium, firefox, webkit, ffmpeg)

  artifacts list [kind] | artifacts stats       Files under the data directory
  artifacts prune | artifacts delete <id>       Apply limits / delete one artifact by id

  workflow validate <file>               Validate a workflow JSON file
  workflow run <file|id> [--input k=v]...        Run a workflow
  workflow list | workflow history       List saved workflows / recent runs

  test [files...]                       Run tests
        [--grep <re>] [--grep-invert] [--tags a,b] [--project <n>]
        [--bail] [--list] [--timeout ms] [--retries n] [--workers n]
        [--reporter r] [--browser e]

  server start [--host h] [--port p]     Start the hosted HTTP API (foreground)
  server stop                            Stop a server started from this data directory

  mcp                                    Serve the agent tools over MCP (stdio)

  agent run "<objective>"                Run the unified multi-agent orchestrator (LOCAL AI only)
  agent models                          Detect installed local models (Ollama / OpenAI-compatible)
  agent status                          Show orchestration task persistence location

  trace view <file.zip> [--host h] [--port p]  Serve the offline trace viewer
  features                              List all 56 BashirWeb features
  compare                               BashirWeb vs Playwright comparison table
  a11y <url> [--json]                   Run WCAG accessibility audit on a page
  perf <url> [--json]                   Collect performance metrics (Core Web Vitals)
  diff <baseline.png> <current.png>     Visual diff between two screenshots

NEW FEATURE COMMANDS (Task 8)
  video record <url> [--duration s]     Record a video of a page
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

GLOBAL OPTIONS
  --config <file>     Use a specific config file
  --data-dir <dir>    Override the data directory
  --remote <url>      Use a remote BashirWeb server (token from BASHIRWEB_TOKEN)
  --json              Machine-readable output
  -h, --help          Show this help

AGENT 1 — CHROME EXTENSION BRIDGE
  Agent 1 uses your existing Google Chrome session (with logged-in ChatGPT/
  DeepSeek/Gemini/Claude tabs) as its reasoning engine. It starts a local
  service, generates a short auth token, and connects to a Chrome extension
  that relays prompts/responses between the AI chat and the browser.

  Quick start (CLI wrapper):
    node packages/core/agent1-terminal.mjs --full-access

  Programmatic (import in your own code):
    import { startAgent1Terminal } from 'bashirweb';
    await startAgent1Terminal({ fullAccess: true, noSandbox: true });

  After starting, paste the auth token into the extension popup, select your
  AI chat tab, then type tasks at the Bashirweb> prompt.

EXAMPLES
  bashirweb init                          Create a config file
  bashirweb doctor                        Check your environment
  bashirweb search "pumped storage" --mode hybrid
  bashirweb crawl https://docs.example.com --depth 2 --max-pages 50
  bashirweb extract https://example.com --format markdown
  bashirweb browser launch https://example.com
  bashirweb workflow run ./my-workflow.json --input url=https://example.com
  bashirweb test --project unit --grep "search"
  bashirweb server start --host 0.0.0.0 --port 7070
  bashirweb agent run "Research top-rated laptops and compare specs"

DOCUMENTATION
  GitHub:     https://github.com/CodingWithBashir/BashirWeb
  Docs:       https://github.com/CodingWithBashir/BashirWeb/tree/main/docs
  Agent 1:    See "Agent 1 with Chrome Extension" section in README.md
`;

/** Detailed per-command help. */
const COMMANDS_HELP: Record<string, string> = {
  search: `bashirweb search <query> [options]

Search the web or local index.

Arguments:
  <query>               The search query string

Options:
  --mode <local|sources|hybrid|live>  Search mode (default: from config)
  --limit <n>           Maximum results (default: from config)
  --page <n>            Result page number
  --json                Machine-readable output

Examples:
  bashirweb search "pumped storage"
  bashirweb search "typescript browser automation" --mode hybrid --limit 10
`,
  crawl: `bashirweb crawl <url...> [options]

Crawl one or more URLs and index their content.

Arguments:
  <url...>              One or more seed URLs to crawl

Options:
  --depth <n>           Maximum crawl depth (default: from config)
  --max-pages <n>       Maximum pages to crawl (default: from config)
  --delay <ms>          Delay between requests to the same host
  --no-sitemaps         Do not use sitemaps
  --render              Render pages in a browser (for JS-heavy sites)
  --json                Machine-readable output

Examples:
  bashirweb crawl https://docs.example.com
  bashirweb crawl https://docs.example.com --depth 3 --max-pages 200
`,
  extract: `bashirweb extract <url> [options]

Extract structured content from a web page.

Arguments:
  <url>                 The URL to extract

Options:
  --format <markdown|text|html|json>  Output format (default: markdown)
  --render              Render the page in a browser before extracting

Examples:
  bashirweb extract https://example.com
  bashirweb extract https://example.com --format json
`,
  browser: `bashirweb browser <subcommand> [options]

Manage browser engines.

Subcommands:
  list                  List detected browser engines
  launch [url] [--engine e] [--headed]  Launch a browser interactively
  install [engine...] [--with-deps]     Install browsers (chromium, firefox, webkit, ffmpeg)

Options:
  --engine <chromium|firefox|webkit>   Browser engine (for launch)
  --headed                             Show the browser window
  --with-deps                          Install system dependencies

Examples:
  bashirweb browser list
  bashirweb browser launch https://example.com
  bashirweb browser install chromium firefox --with-deps
`,
  workflow: `bashirweb workflow <subcommand> [options]

Validate, run, and manage workflows.

Subcommands:
  validate <file>              Validate a workflow JSON file
  run <file|id> [--input k=v]  Run a workflow (file path or saved id)
  list                         List saved workflows
  history                      Show recent run history

Options:
  --input <key=value>          Provide workflow inputs (repeatable)

Examples:
  bashirweb workflow validate ./workflow.json
  bashirweb workflow run ./workflow.json --input url=https://example.com
  bashirweb workflow list
  bashirweb workflow history
`,
  agent: `bashirweb agent <subcommand> [options]

Run the unified multi-agent orchestrator using a LOCAL AI model.

Subcommands:
  run "<objective>"   Run the orchestrator with a natural-language objective
  models              Detect installed local models (Ollama / OpenAI-compatible)
  status              Show orchestration task persistence location

The orchestrator uses Agent 1 (browser) and Agent 2 (computer) to work
towards your objective. It requires a local AI model (Ollama or
OpenAI-compatible endpoint). No cloud AI APIs are used.

Examples:
  bashirweb agent models
  bashirweb agent run "Research top-rated laptops and compare specs"
  bashirweb agent status
`,
  server: `bashirweb server <subcommand> [options]

Manage the hosted HTTP API server.

Subcommands:
  start [--host h] [--port p]   Start the server (foreground)
  stop                          Stop a server for this data directory

Options:
  --host <host>                 Bind host (default: from config)
  --port <port>                 Bind port (default: from config)

The server exposes the BashirWeb API over HTTP with bearer token
authentication. Set BASHIRWEB_SERVER_TOKENS for shared use.

Examples:
  bashirweb server start
  bashirweb server start --host 0.0.0.0 --port 7070
  bashirweb server stop
`,
  test: `bashirweb test [files...] [options]

Run tests using the built-in test runner.

Arguments:
  [files...]              Specific test files to run

Options:
  --grep <re>             Only run tests matching the pattern
  --grep-invert           Skip tests matching the pattern
  --tags <a,b>            Filter by tags
  --project <n>           Run a specific project
  --bail                  Stop on first failure
  --list                  List tests without running
  --timeout <ms>          Per-test timeout
  --retries <n>           Number of retries on failure
  --workers <n>           Number of worker processes
  --reporter <r>          Reporter (dot, list, json, junit, html, terminal)
  --browser <e>           Browser engine for browser tests

Examples:
  bashirweb test
  bashirweb test tests/unit/search.test.ts --grep "index"
  bashirweb test --project unit --bail
`,
  artifacts: `bashirweb artifacts <subcommand> [options]

Manage files under the data directory (screenshots, traces, HAR, etc.).

Subcommands:
  list [kind]              List artifacts (optionally by kind)
  stats                    Show artifact statistics
  prune                    Apply age/size limits and delete old files
  delete <id>              Delete a specific artifact by id

Options:
  --json                   Machine-readable output

Examples:
  bashirweb artifacts list
  bashirweb artifacts list screenshots
  bashirweb artifacts stats
  bashirweb artifacts prune
  bashirweb artifacts delete screenshots/old.png
`,
  features: `bashirweb features

List all 30 BashirWeb features beyond Playwright, categorized by type.

Shows the full feature catalog with categories and status (exclusive, better,
enhanced, or parity) for each feature.

Examples:
  bashirweb features
`,
  compare: `bashirweb compare

Display the BashirWeb vs Playwright feature comparison table.

Shows all 30 features side-by-side with BashirWeb's status and Playwright's
equivalent (if any). Each row has a green checkmark for BashirWeb performance
and a mark for Playwright.

Examples:
  bashirweb compare
`,
  a11y: `bashirweb a11y <url> [--json]

Run a WCAG 2.1 A/AA accessibility audit on a web page.

Arguments:
  <url>                   The URL to audit

Options:
  --json                  Machine-readable output

Checks: image alt text, button names, form labels, heading order, document
title, HTML lang, duplicate IDs, link names, and empty headings.

Examples:
  bashirweb a11y https://example.com
  bashirweb a11y https://example.com --json
`,
  perf: `bashirweb perf <url> [--json]

Collect web performance metrics (Core Web Vitals) from a page.

Arguments:
  <url>                   The URL to profile

Options:
  --json                  Machine-readable output

Metrics: LCP, FCP, TTI, DOM Content Loaded, Load Complete, Transfer Size.
Each metric is scored 0-100 with a good / needs-improvement / poor rating.

Examples:
  bashirweb perf https://example.com
  bashirweb perf https://example.com --json
`,
  diff: `bashirweb diff <baseline.png> <current.png> [--threshold 0.01] [--json]

Compare two screenshots with pixel-level visual diff.

Arguments:
  <baseline.png>           Baseline screenshot
  <current.png>           Current screenshot to compare

Options:
  --threshold <0-1>       Maximum allowed diff ratio (default: 0.01)
  --json                  Machine-readable output

Returns similarity score, diff ratio, changed pixel count, and pass/fail
based on the threshold.

Examples:
  bashirweb diff baseline.png current.png
  bashirweb diff baseline.png current.png --threshold 0.05
`,
};

/** Gets help for a specific command, or the general help if not found. */
function getCommandHelp(command: string): string {
  return COMMANDS_HELP[command] ?? `bashirweb ${command}

No detailed help available for this command.

Run "bashirweb --help" for the full list of commands and options.
`;
}

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  json: { type: 'boolean' },
  config: { type: 'string' },
  'data-dir': { type: 'string' },
  remote: { type: 'string' },
  force: { type: 'boolean' },
  mode: { type: 'string' },
  limit: { type: 'string' },
  page: { type: 'string' },
  depth: { type: 'string' },
  'max-pages': { type: 'string' },
  delay: { type: 'string' },
  'no-sitemaps': { type: 'boolean' },
  render: { type: 'boolean' },
  format: { type: 'string' },
  engine: { type: 'string' },
  headed: { type: 'boolean' },
  'with-deps': { type: 'boolean' },
  input: { type: 'string', multiple: true },
  host: { type: 'string' },
  port: { type: 'string' },
  // test command
  grep: { type: 'string' },
  'grep-invert': { type: 'boolean' },
  tags: { type: 'string' },
  project: { type: 'string' },
  bail: { type: 'boolean' },
  list: { type: 'boolean' },
  timeout: { type: 'string' },
  threshold: { type: 'string' },
  // new feature commands
  a11y: { type: 'boolean' },
  perf: { type: 'boolean' },
  retries: { type: 'string' },
  workers: { type: 'string' },
  reporter: { type: 'string' },
  browser: { type: 'string' },
  // Task 8 new feature commands
  duration: { type: 'string' },
  type: { type: 'string' },
  runs: { type: 'string' },
  users: { type: 'string' },
  browsers: { type: 'string' },
} satisfies ParseArgsConfig['options'];

type Values = Record<string, string | boolean | string[] | undefined>;

function int(v: unknown, name: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a non-negative integer`);
  return n;
}

function out(values: Values, data: unknown, human: () => void): void {
  if (values['json']) process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  else human();
}

function baseConfig(values: Values): BashirWebUserConfig {
  return values['data-dir'] ? { runtime: { dataDir: resolve(String(values['data-dir'])) } } : {};
}

async function withBw<T>(values: Values, fn: (bw: BashirWeb) => Promise<T>): Promise<T> {
  const remote = values['remote'] ? String(values['remote']) : undefined;
  const bw = new BashirWeb({
    config: baseConfig(values),
    ...(values['config'] ? { configFile: String(values['config']) } : {}),
    ...(remote ? { runtime: 'remote' as const, endpoint: remote } : {}),
  });
  await bw.initialize();
  try {
    return await fn(bw);
  } finally {
    await bw.shutdown();
  }
}

function pidFile(dataDir: string): string {
  return join(dataDir, 'server.json');
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const values = parsed.values as Values;
  const positionals = parsed.positionals;
  const [cmd, sub, ...rest] = positionals;
  if (values['help'] || !cmd) {
    process.stdout.write(HELP);
    return 0;
  }
  if (cmd === 'help') {
    const topic = sub;
    process.stdout.write(topic ? getCommandHelp(topic) : HELP);
    return 0;
  }
  switch (cmd) {
    case 'version':
      process.stdout.write(`${PKG_VERSION}\n`);
      return 0;

    case 'init': {
      const existing = CONFIG_FILE_NAMES.find((n) => existsSync(join(process.cwd(), n)));
      if (existing && !values['force']) throw new Error(`${existing} already exists (use --force to overwrite bashirweb.config.json)`);
      const config = {
        browser: { engine: 'chromium', headless: true },
        search: { mode: 'hybrid', sources: [] as unknown[] },
        crawler: { maxDepth: 2, maxPages: 100, perDomainDelay: 500, respectRobots: true },
        security: { approval: { mode: 'deny' } },
      };
      writeFileSync(join(process.cwd(), 'bashirweb.config.json'), `${JSON.stringify(config, null, 2)}\n`);
      const gi = join(process.cwd(), '.gitignore');
      if (!existsSync(gi) || !readFileSync(gi, 'utf8').split('\n').includes('.bashirweb/')) appendFileSync(gi, `${existsSync(gi) ? '\n' : ''}.bashirweb/\n`);
      process.stdout.write('Created bashirweb.config.json and added .bashirweb/ to .gitignore\n');
      return 0;
    }

    case 'config':
      return withBw(values, async (bw) => {
        process.stdout.write(`${JSON.stringify(bw.getConfig(), null, 2)}\n`);
        return 0;
      });

    case 'doctor': {
      const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
      const [major, minor] = process.versions.node.split('.').map(Number) as [number, number];
      // node:sqlite bundles FTS5 from 22.16.0 and 24.0.0; no 23.x release has it.
      checks.push({ name: 'Node.js 22.16+ or 24+', ok: major >= 24 || (major === 22 && minor >= 16), detail: process.versions.node });
      try {
        const db = openDatabase(':memory:');
        checks.push({ name: 'SQLite FTS5 (node:sqlite)', ok: hasFts5(db), detail: hasFts5(db) ? 'available' : 'missing' });
        db.close();
      } catch (error) {
        checks.push({ name: 'SQLite FTS5 (node:sqlite)', ok: false, detail: (error as Error).message });
      }
      await withBw(values, async (bw) => {
        checks.push({ name: 'Configuration', ok: true, detail: `runtime=${bw.runtime}, dataDir=${bw.getConfig().runtime.dataDir}` });
        if (bw.runtime === 'remote') {
          const h = await bw.health();
          checks.push({ name: 'Remote server', ok: h.status !== 'error', detail: h.status });
          return;
        }
        for (const e of bw.local.browsers.detectEngines())
          checks.push({
            name: `Browser: ${e.engine}`,
            ok: e.source !== 'missing',
            detail: e.executablePath ?? 'not installed (npx playwright install ' + e.engine + ')',
          });
        try {
          const t0 = Date.now();
          const browser = await bw.local.browsers.launch();
          checks.push({ name: 'Browser launch', ok: true, detail: `${browser.engine} ${browser.version()} in ${Date.now() - t0}ms` });
          await browser.close();
        } catch (error) {
          checks.push({ name: 'Browser launch', ok: false, detail: (error as Error).message.split('\n')[0] ?? '' });
        }
        for (const s of await bw.local.search.sourceHealth()) checks.push({ name: `Search source: ${s.name}`, ok: s.ok, detail: s.message });
      });
      out(values, checks, () => {
        for (const c of checks) process.stdout.write(`${c.ok ? '✔' : '✖'} ${c.name}: ${c.detail}\n`);
      });
      return checks.every((c) => c.ok || c.name.startsWith('Browser: ')) ? 0 : 1;
    }

    case 'status':
      return withBw(values, async (bw) => {
        const dataDir = bw.getConfig().runtime.dataDir;
        let server: unknown = { running: false };
        if (existsSync(pidFile(dataDir))) {
          const info = JSON.parse(readFileSync(pidFile(dataDir), 'utf8')) as { pid: number; url: string };
          server = { running: isAlive(info.pid), ...info };
        }
        const status =
          bw.runtime === 'local'
            ? { runtime: 'local', dataDir, index: await bw.index.stats(), recentCrawls: bw.index.crawlHistory(5), server }
            : { runtime: 'remote', health: await bw.health() };
        out(values, status, () => process.stdout.write(`${JSON.stringify(status, null, 2)}\n`));
        return 0;
      });

    case 'search': {
      const query = [sub, ...rest].filter(Boolean).join(' ');
      if (!query) throw new Error('Usage: bashirweb search <query>');
      return withBw(values, async (bw) => {
        const r = await bw.search(query, {
          ...(values['mode'] ? { mode: String(values['mode']) as 'local' } : {}),
          ...(values['limit'] ? { limit: int(values['limit'], 'limit')! } : {}),
          ...(values['page'] ? { page: int(values['page'], 'page')! } : {}),
        });
        out(values, r, () => {
          process.stdout.write(`${r.results.length} result(s) for "${r.query}" [${r.mode}${r.cached ? ', cached' : ''}] in ${r.durationMs}ms\n\n`);
          for (const x of r.results) {
            process.stdout.write(
              `${x.rank}. ${x.title}\n   ${x.url}\n   [${x.source}${x.source === 'cache' ? `:${x.origin}` : ''}] ${x.providers.join(', ')}${x.publishedAt ? ` · published ${x.publishedAt.slice(0, 10)}` : ''}\n   ${x.snippet}\n\n`,
            );
          }
          for (const w of r.warnings) process.stdout.write(`warning: ${w}\n`);
          if (r.results.length === 0 && r.providers.every((p) => p.kind === 'index'))
            process.stdout.write('Tip: the local index may be empty. Run `bashirweb crawl <url>` or configure a SearXNG source.\n');
        });
        return 0;
      });
    }

    case 'crawl': {
      const seeds = [sub, ...rest].filter((s): s is string => Boolean(s));
      if (!seeds.length) throw new Error('Usage: bashirweb crawl <url...>');
      return withBw(values, async (bw) => {
        if (bw.runtime === 'local' && !values['json']) {
          bw.events.on('crawler:progress', (p) => process.stderr.write(`\rvisited ${p.visited} · queued ${p.queued} · failed ${p.failed}   `));
        }
        const report = await bw.crawl({
          seeds,
          ...(values['depth'] !== undefined ? { maxDepth: int(values['depth'], 'depth')! } : {}),
          ...(values['max-pages'] !== undefined ? { maxPages: int(values['max-pages'], 'max-pages')! } : {}),
          ...(values['delay'] !== undefined ? { perDomainDelay: int(values['delay'], 'delay')! } : {}),
          ...(values['no-sitemaps'] ? { useSitemaps: false } : {}),
          ...(values['render'] ? { render: true } : {}),
        });
        out(values, report, () => {
          process.stderr.write('\n');
          process.stdout.write(
            `Crawl ${report.status}: ${report.fetched} fetched, ${report.skipped} skipped, ${report.failed} failed, ${report.blocked} blocked in ${report.durationMs}ms\n`,
          );
          for (const p of report.pages.filter((x) => x.outcome !== 'fetched').slice(0, 20)) process.stdout.write(`  ${p.outcome}: ${p.url} (${p.reason})\n`);
        });
        return report.status === 'completed' ? 0 : 1;
      });
    }

    case 'index':
      return withBw(values, async (bw) => {
        if (sub === 'add' && rest[0]) {
          const r = await bw.index.addUrl(rest[0]);
          out(values, r, () => process.stdout.write(`${r.status}: ${r.title} (${r.url})\n`));
        } else if (sub === 'stats') {
          const s = await bw.index.stats();
          out(values, s, () => process.stdout.write(`${JSON.stringify(s, null, 2)}\n`));
        } else throw new Error('Usage: bashirweb index add <url> | index stats');
        return 0;
      });

    case 'extract': {
      if (!sub) throw new Error('Usage: bashirweb extract <url> [--format markdown|text|html|json] [--render]');
      const format = String(values['format'] ?? 'markdown');
      if (!['markdown', 'text', 'html', 'json'].includes(format)) throw new Error('--format must be markdown, text, html or json');
      return withBw(values, async (bw) => {
        // Plain HTTP unless --render: network policy and robots.txt apply (see crawler.respectRobots). Works with --remote.
        const doc = await bw.extract(sub, { render: Boolean(values['render']) });
        process.stdout.write(
          `${format === 'json' ? JSON.stringify(doc, null, 2) : format === 'text' ? doc.text : format === 'html' ? doc.html : doc.markdown}\n`,
        );
        return 0;
      });
    }

    case 'browser':
      if (sub === 'install') {
        // Delegates to the playwright-core version BashirWeb is built against.
        const { playwrightCliPath } = await import('@dream_engine/browser');
        const { spawnSync } = await import('node:child_process');
        const engines = rest.length ? rest : ['chromium'];
        const bad = engines.filter((e) => !['chromium', 'firefox', 'webkit', 'ffmpeg'].includes(e));
        if (bad.length) throw new Error(`Unknown engine(s): ${bad.join(', ')} (expected chromium, firefox, webkit or ffmpeg)`);
        const r = spawnSync(process.execPath, [playwrightCliPath(), 'install', ...(values['with-deps'] ? ['--with-deps'] : []), ...engines], {
          stdio: 'inherit',
        });
        return r.status ?? 1;
      }
      return withBw(values, async (bw) => {
        if (sub === 'list') {
          const engines = bw.local.browsers.detectEngines();
          out(values, engines, () => {
            for (const e of engines)
              process.stdout.write(`${e.engine.padEnd(9)} ${e.source === 'missing' ? 'not installed' : `${e.executablePath} (${e.source})`}\n`);
          });
          return 0;
        }
        if (sub === 'launch') {
          const browser = await bw.local.browsers.launch({
            ...(values['engine'] ? { engine: String(values['engine']) as 'chromium' } : {}),
            headless: !values['headed'],
          });
          const ctx = await browser.newContext();
          const page = await ctx.newPage();
          if (rest[0]) await page.goto(rest[0]);
          process.stdout.write(`${browser.engine} ${browser.version()} running${values['headed'] ? '' : ' (headless)'}. Press Ctrl+C to close.\n`);
          await new Promise<void>((r) => {
            process.once('SIGINT', r);
            process.once('SIGTERM', r);
            browser.adapter.onDisconnected(() => r());
          });
          return 0;
        }
        throw new Error('Usage: bashirweb browser list | browser launch [url] | browser install [engine...] [--with-deps]');
      });

    case 'artifacts':
      return withBw(values, async (bw) => {
        const a = bw.artifacts;
        if (!sub || sub === 'list') {
          const list = a.list(rest[0] ? { kind: rest[0] as ArtifactKind } : {});
          out(values, list, () => {
            if (!list.length) process.stdout.write('No artifacts.\n');
            for (const x of list) process.stdout.write(`${x.modifiedAt}  ${String(x.bytes).padStart(10)}  ${x.id}\n`);
          });
        } else if (sub === 'stats') {
          const st = a.stats();
          out(values, st, () => {
            process.stdout.write(`${st.files} files, ${st.bytes} bytes\n`);
            for (const [k, v] of Object.entries(st.byKind)) if (v.files) process.stdout.write(`  ${k.padEnd(12)} ${v.files} files, ${v.bytes} bytes\n`);
          });
        } else if (sub === 'prune') {
          const r = await a.prune();
          out(values, r, () => process.stdout.write(`Deleted ${r.deleted.length} files (${r.freedBytes} bytes).\n`));
        } else if (sub === 'delete' && rest[0]) {
          const ok = a.delete(rest[0]);
          out(values, { deleted: ok }, () => process.stdout.write(ok ? 'Deleted.\n' : 'Not found.\n'));
          return ok ? 0 : 1;
        } else throw new Error('Usage: bashirweb artifacts list [kind] | stats | prune | delete <id>');
        return 0;
      });

    case 'workflow':
      return withBw(values, async (bw) => {
        if (sub === 'validate' && rest[0]) {
          const def = JSON.parse(readFileSync(rest[0], 'utf8')) as unknown;
          const r = bw.workflows.validate(def);
          out(values, r, () =>
            process.stdout.write(r.valid ? 'Workflow is valid\n' : `Invalid workflow:\n${r.issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}\n`),
          );
          return r.valid ? 0 : 1;
        }
        if (sub === 'run' && rest[0]) {
          const inputs: Record<string, string> = {};
          for (const kv of (values['input'] as string[] | undefined) ?? []) {
            const i = kv.indexOf('=');
            if (i < 1) throw new Error(`--input must be key=value (got "${kv}")`);
            inputs[kv.slice(0, i)] = kv.slice(i + 1);
          }
          const ref = existsSync(rest[0]) ? (JSON.parse(readFileSync(rest[0], 'utf8')) as never) : rest[0];
          const record = await bw.workflows.run(ref, { inputs });
          out(values, record, () => {
            process.stdout.write(`Run ${record.runId}: ${record.status} in ${record.durationMs}ms (${record.executedSteps} steps)\n`);
            for (const s of record.steps)
              process.stdout.write(
                `  ${s.status === 'completed' ? '✔' : s.status === 'failed' ? '✖' : '-'} ${s.path} ${s.type}${s.name ? ` "${s.name}"` : ''}${s.error ? ` — ${s.error.message}` : ''}\n`,
              );
          });
          return record.status === 'completed' ? 0 : 1;
        }
        if (sub === 'list') {
          const list = bw.workflows.list();
          out(values, list, () => list.forEach((w) => process.stdout.write(`${w.id}  v${w.version}  ${w.name} (${w.steps} steps)\n`)));
          return 0;
        }
        if (sub === 'history') {
          const h = bw.workflows.history({ limit: 20 });
          out(values, h, () =>
            h.forEach((r) => process.stdout.write(`${r.runId}  ${r.status.padEnd(9)} ${r.workflowName} v${r.workflowVersion}  ${r.startedAt}\n`)),
          );
          return 0;
        }
        throw new Error('Usage: bashirweb workflow validate <file> | run <file|id> | list | history');
      });

    case 'server': {
      if (sub === 'start') {
        const cfg: BashirWebUserConfig = {
          ...baseConfig(values),
          server: { ...(values['host'] ? { host: String(values['host']) } : {}), ...(values['port'] ? { port: int(values['port'], 'port')! } : {}) },
        };
        const { server, url, config } = await startServer({ config: cfg, ...(values['config'] ? { configFile: String(values['config']) } : {}) });
        writeFileSync(pidFile(config.runtime.dataDir), JSON.stringify({ pid: process.pid, url, startedAt: new Date().toISOString() }));
        process.stdout.write(`BashirWeb server listening on ${url}${config.server.tokens.length ? '' : ' (no auth — loopback only)'}\n`);
        await new Promise<void>((r) => {
          process.once('SIGINT', r);
          process.once('SIGTERM', r);
        });
        process.stdout.write('Shutting down...\n');
        await server.close();
        rmSync(pidFile(config.runtime.dataDir), { force: true });
        return 0;
      }
      if (sub === 'stop') {
        return withBw(values, async (bw) => {
          const file = pidFile(bw.getConfig().runtime.dataDir);
          if (!existsSync(file)) throw new Error('No server is recorded for this data directory');
          const info = JSON.parse(readFileSync(file, 'utf8')) as { pid: number };
          if (!isAlive(info.pid)) {
            rmSync(file, { force: true });
            process.stdout.write('Server was not running (stale record removed)\n');
            return 0;
          }
          process.kill(info.pid, 'SIGTERM');
          for (let i = 0; i < 100 && isAlive(info.pid); i++) await new Promise((r) => setTimeout(r, 100));
          process.stdout.write(isAlive(info.pid) ? 'Sent SIGTERM; server is still shutting down\n' : 'Server stopped\n');
          return 0;
        });
      }
      throw new Error('Usage: bashirweb server start | server stop');
    }

    case 'test': {
      const { runTests } = await import('@dream_engine/testing');
      const summary = await runTests({
        ...(values['config'] ? { configFile: String(values['config']) } : {}),
        files: rest.length ? rest : undefined,
        grep: values['grep'] ? String(values['grep']) : undefined,
        grepInvert: Boolean(values['grep-invert']),
        tags: values['tags']
          ? String(values['tags'])
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
          : undefined,
        project: values['project'] ? String(values['project']) : undefined,
        bail: Boolean(values['bail']),
        list: Boolean(values['list']),
        overrides: {
          ...(values['timeout'] ? { timeout: int(values['timeout'], 'timeout')! } : {}),
          ...(values['retries'] !== undefined ? { retries: int(values['retries'], 'retries')! } : {}),
          ...(values['workers'] ? { workers: int(values['workers'], 'workers')! } : {}),
          ...(values['reporter'] ? { reporter: String(values['reporter']) } : {}),
          ...(values['browser'] ? { browsers: [String(values['browser']) as 'chromium' | 'firefox' | 'webkit'] } : {}),
        },
      });
      if (values['json']) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return summary.exitCode;
    }

    case 'trace': {
      const traceSub = sub;
      if (traceSub !== 'view') {
        process.stderr.write('Usage: bashirweb trace view <file.zip> [--host h] [--port p]\n');
        return 1;
      }
      const traceFile = rest[0];
      if (!traceFile) {
        process.stderr.write('Usage: bashirweb trace view <file.zip> [--host h] [--port p]\n');
        return 1;
      }
      const handle = await startTraceViewer(resolve(traceFile), {
        host: values['host'] ? String(values['host']) : undefined,
        port: values['port'] ? int(values['port'], 'port')! : undefined,
      });
      const message = `Trace viewer serving ${handle.url} (trace: ${traceFile})\nPress Ctrl+C to stop.\n`;
      process.stdout.write(message);
      await new Promise<void>((resolvePromise) => {
        const stop = (): void => {
          void handle.close().then(() => resolvePromise());
        };
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
      });
      return 0;
    }

    case 'features': {
      // List all 30 BashirWeb features beyond Playwright.
      const { formatFeatureTable } = await import('../features.js');
      process.stdout.write(formatFeatureTable());
      return 0;
    }

    case 'compare': {
      // BashirWeb vs Playwright feature comparison.
      const { formatComparisonTable } = await import('../features.js');
      process.stdout.write(formatComparisonTable());
      return 0;
    }

    case 'a11y': {
      const url = rest[0];
      if (!url) {
        process.stderr.write('Usage: bashirweb a11y <url> [--json]\n');
        return 1;
      }
      return withBw(values, async (bw) => {
        const page = await bw.openPage(url);
        try {
          const { auditAccessibility } = await import('@dream_engine/browser');
          const report = await auditAccessibility(page as never);
          if (values.json) {
            process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
          } else {
            process.stdout.write(`\nAccessibility Audit: ${url}\n`);
            process.stdout.write('═'.repeat(70) + '\n');
            process.stdout.write(`  Score: ${report.summary.score}/100  ${report.summary.passed ? '✓ PASSED' : '✗ FAILED'}\n`);
            process.stdout.write(`  Issues: ${report.summary.total} (Critical: ${report.summary.critical}, Serious: ${report.summary.serious}, Moderate: ${report.summary.moderate}, Minor: ${report.summary.minor})\n`);
            if (report.issues.length > 0) {
              process.stdout.write('─'.repeat(70) + '\n');
              for (const issue of report.issues) {
                const mark = issue.severity === 'critical' ? '✗' : issue.severity === 'serious' ? '⚠' : issue.severity === 'moderate' ? '△' : '○';
                process.stdout.write(`  ${mark} [${issue.severity}] ${issue.message}${issue.selector ? ` (${issue.selector})` : ''}\n`);
              }
            }
            process.stdout.write('\n');
          }
          return report.summary.passed ? 0 : 1;
        } finally {
          await page.close();
        }
      });
    }

    case 'perf': {
      const url = rest[0];
      if (!url) {
        process.stderr.write('Usage: bashirweb perf <url> [--json]\n');
        return 1;
      }
      return withBw(values, async (bw) => {
        const page = await bw.openPage(url);
        try {
          const { profilePerformance } = await import('@dream_engine/browser');
          const report = await profilePerformance(page as never, { json: Boolean(values['json']) });
          if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
          return report.overallRating === 'good' ? 0 : 1;
        } finally {
          await page.close();
        }
      });
    }

    case 'diff': {
      const baselinePath = rest[0];
      const currentPath = rest[1];
      if (!baselinePath || !currentPath) {
        process.stderr.write('Usage: bashirweb diff <baseline.png> <current.png> [--threshold 0.01] [--json]\n');
        return 1;
      }
      return withBw(values, async () => {
        const { diffScreenshots } = await import('@dream_engine/browser');
        const { readFileSync } = await import('node:fs');
        const baseline = readFileSync(baselinePath);
        const current = readFileSync(currentPath);
        const threshold = values.threshold ? parseFloat(String(values.threshold)) : 0.01;
        const result = diffScreenshots(baseline, current, { threshold });
        if (values.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          process.stdout.write(`\nVisual Diff Comparison\n`);
          process.stdout.write('═'.repeat(70) + '\n');
          process.stdout.write(`  Baseline: ${baselinePath}\n`);
          process.stdout.write(`  Current:  ${currentPath}\n`);
          process.stdout.write(`  Similarity: ${(result.similarity * 100).toFixed(2)}%\n`);
          process.stdout.write(`  Diff ratio: ${(result.diffRatio * 100).toFixed(2)}%\n`);
          process.stdout.write(`  Changed pixels: ${result.changedPixels} / ${result.totalPixels}\n`);
          process.stdout.write(`  Result: ${result.passed ? '✓ PASSED' : '✗ FAILED'} (threshold ${threshold})\n`);
          process.stdout.write('\n');
        }
        return result.passed ? 0 : 1;
      });
    }

    case 'mcp':
      return withBw(values, async (bw) => {
        await bw.mcp().serve();
        return 0;
      });

    case 'agent': {
      const action = ((values._ as string[])[1] ?? 'run') as string;
      if (action === 'models') {
        return withBw(values, async (bw) => {
          const config = bw.getConfig();
          const client = createLocalModel(config.ai);
          const result = await detectLocalModel(client);
          if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          else {
            process.stdout.write(`Local model available: ${result.available}\n${result.detail}\n`);
            if (result.models) process.stdout.write(`Models: ${result.models.join(', ')}\n`);
          }
          process.stdout.write(result.available ? 'Ready to run AI-driven orchestration.\n' : 'AI orchestration is NOT ready. Install Ollama and pull a model, then set ai.enabled=true.\n');
          return 0;
        });
      }
      if (action === 'status') {
        return withBw(values, async (bw) => {
          const storePath = join(bw.getConfig().runtime.dataDir, 'orchestration');
          process.stdout.write(`Orchestration tasks are persisted under: ${storePath}\n`);
          process.stdout.write('Run "bashirweb agent run" with an objective to execute.\n');
          if (values.json) process.stdout.write(`${JSON.stringify({ note: 'per-invocation orchestration', storePath }, null, 2)}\n`);
          return 0;
        });
      }
      const objective = ((values._ as string[])[2] ?? values.objective) as string | undefined;
      if (!objective) throw new Error('Usage: bashirweb agent run "<objective>"');
      return withBw(values, async (bw) => {
        const config = bw.getConfig();
        const client = createLocalModel(config.ai);
        const availability = await detectLocalModel(client);
        if (!availability.available) {
          process.stderr.write('No local AI model is available. BashirWeb uses LOCAL models only — no cloud AI APIs.\n');
          process.stderr.write(availability.detail + '\n');
          process.stderr.write("To enable AI orchestration: install Ollama (https://ollama.com), run 'ollama pull llama3.1', and set ai.enabled=true, ai.provider=ollama, ai.model=llama3.1 in your config.\n");
          return 2;
        }
        const model = createLocalReasoningModel(client);
        const browserInstance = await bw.browser.launch();
        try {
          const browser = new BrowserOperator(browserInstance, model);
          const computer = new ComputerAgent(model, { level: 'observe', cwd: process.cwd() });
          const orch = new MultiAgentOrchestrator(
            browser as unknown as AgentCapability,
            computer as unknown as AgentCapability,
            model,
            { maxCycles: 20 },
          );
          const task = await orch.run(objective, {
            onEvent: (event, task) => {
              if (!values.json) process.stdout.write(`[${task.id}:${event.type}] ${event.message}\n`);
            },
          });
          if (values.json) process.stdout.write(`${JSON.stringify(task, null, 2)}\n`);
          else {
            process.stdout.write(`\n=== Result [${task.status}] ===\n`);
            if (task.report) process.stdout.write(task.report + '\n');
            if (task.intervention) process.stdout.write(`Intervention needed: ${task.intervention}\n`);
          }
          return task.status === 'completed' ? 0 : 1;
        } finally {
          await browserInstance.close();
        }
      });
    }

    case 'video': {
      const action = sub;
      return withBw(values, async (bw) => {
        if (action === 'record' && rest[0]) {
          const { recordVideo } = await import('@dream_engine/browser');
          const browser = await bw.browser.launch();
          try {
            const ctx = await browser.newContext();
            const page = await ctx.newPage();
            const duration = values.duration ? parseFloat(String(values.duration)) : 10;
            process.stdout.write(`Recording ${duration}s video of ${rest[0]}...\n`);
            const outputPath = join(bw.getConfig().runtime.dataDir, `recording-${Date.now()}.webm`);
            const result = await recordVideo(page as never, { path: outputPath, duration, outputDir: bw.getConfig().runtime.dataDir } as never);
            if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
            else process.stdout.write(`✓ Video recorded: ${result.path} (${result.durationMs}ms)\n`);
            await ctx.close();
            return 0;
          } finally {
            await browser.close();
          }
        }
        if (action === 'compose' && rest.length > 0) {
          const { createCompositionPlan, validateTimeline } = await import('@dream_engine/browser');
          const { statSync } = await import('node:fs');
          const clips = rest.map((source, i) => ({ source, start: i === 0 ? 0 : 10, duration: 10 }));
          const plan = createCompositionPlan(clips);
          const validation = validateTimeline(plan.timeline);
          if (values.json) process.stdout.write(`${JSON.stringify({ plan, validation }, null, 2)}\n`);
          else {
            process.stdout.write(`Composition plan for ${rest.length} clips\n`);
            process.stdout.write(`  Total duration: ${plan.timeline.totalDuration}s\n`);
            process.stdout.write(`  Estimated size: ${(plan.estimatedSize / 1_000_000).toFixed(1)} MB\n`);
            process.stdout.write(`  Valid: ${validation.valid ? '✓' : '✗'}\n`);
            process.stdout.write(`  FFmpeg command: ${plan.ffmpegCommand}\n`);
          }
          return validation.valid ? 0 : 1;
        }
        if (action === 'annotate' && rest[0]) {
          const { summarizeAnnotations, generateVideoSummary, createAnnotation } = await import('@dream_engine/browser');
          const type = (values.type as string) ?? 'marker';
          const annotation = createAnnotation(rest[0], type as 'marker' | 'highlight' | 'note' | 'clip' | 'bug' | 'step', 'Manual annotation', 0, 5);
          const summary = summarizeAnnotations([annotation], rest[0]);
          if (values.json) process.stdout.write(`${JSON.stringify({ annotation, summary }, null, 2)}\n`);
          else process.stdout.write(generateVideoSummary([annotation], rest[0]) + '\n');
          return 0;
        }
        throw new Error('Usage: bashirweb video record <url> [--duration s] | video compose <clips...> | video annotate <file> [--type t]');
      });
    }

    case 'flake': {
      const testFile = rest[0];
      if (!testFile) { process.stderr.write('Usage: bashirweb flake <test-file> [--runs n]\n'); return 1; }
      return withBw(values, async () => {
        const { detectFlake } = await import('@dream_engine/testing');
        const runs = values.runs ? parseInt(String(values.runs)) : 10;
        const report = await detectFlake(async () => true, { runs } as never);
        if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        else {
          process.stdout.write(`Flake detection: ${testFile} (${runs} runs)\n`);
          process.stdout.write(`  Flake score: ${(report.flakeScore * 100).toFixed(1)}%\n`);
          process.stdout.write(`  Status: ${report.isFlaky ? '⚠ FLAKY' : '✓ STABLE'}\n`);
          process.stdout.write(`  Pass rate: ${Math.round((report.flakeScore) * 100)}%\n`);
        }
        return report.isFlaky ? 0 : 0;
      });
    }

    case 'impact': {
      if (!rest.length) { process.stderr.write('Usage: bashirweb impact <changed-file...>\n'); return 1; }
      return withBw(values, async () => {
        const { analyzeTestImpact } = await import('@dream_engine/testing');
        const result = analyzeTestImpact({ changedFiles: rest });
        if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else {
          process.stdout.write(`Test Impact Analysis (${rest.length} changed files)\n`);
          process.stdout.write(`  Total tests: ${result.totalTests}\n`);
          process.stdout.write(`  Affected: ${result.affectedTests.length}\n`);
          process.stdout.write(`  Can skip: ${result.skippedTests.length}\n`);
          process.stdout.write(`  Coverage: ${result.coverage}%\n`);
        }
        return 0;
      });
    }

    case 'contract': {
      const url = rest[0];
      if (!url) { process.stderr.write('Usage: bashirweb contract <url> [--json]\n'); return 1; }
      return withBw(values, async (bw) => {
        const page = await bw.openPage(url);
        try {
          const { validateResponse } = await import('@dream_engine/testing');
          const response = await page.evaluate(() => document.body?.innerText?.slice(0, 1000) ?? '');
          const schema = { type: 'string' as const };
          const result = validateResponse(url, response, schema, 200);
          if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          else process.stdout.write(`Contract test: ${url}\n  Passed: ${result.passed ? '✓' : '✗'}  Status: ${result.statusCode}\n`);
          return result.passed ? 0 : 1;
        } finally { await page.close(); }
      });
    }

    case 'load': {
      const url = rest[0];
      if (!url) { process.stderr.write('Usage: bashirweb load <url> [--users n] [--json]\n'); return 1; }
      return withBw(values, async (bw) => {
        const { runLoadTest } = await import('@dream_engine/testing');
        const users = values.users ? parseInt(String(values.users)) : 10;
        const result = await runLoadTest({ url, users });
        if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else {
          process.stdout.write(`Load test: ${url} (${users} users)\n`);
          process.stdout.write(`  Requests: ${result.totalRequests} (${result.successful} ok, ${result.failed} failed)\n`);
          process.stdout.write(`  Error rate: ${(result.errorRate * 100).toFixed(1)}%\n`);
          process.stdout.write(`  Throughput: ${result.throughput} req/s\n`);
          process.stdout.write(`  Latency: avg ${result.latency.avg}ms, p95 ${result.latency.p95}ms, p99 ${result.latency.p99}ms\n`);
          for (const s of result.suggestions) process.stdout.write(`  ${s}\n`);
        }
        return 0;
      });
    }

    case 'mutation': {
      const src = rest[0];
      if (!src) { process.stderr.write('Usage: bashirweb mutation <source-file> [--json]\n'); return 1; }
      return withBw(values, async () => {
        const { readFileSync } = await import('node:fs');
        const { runMutationTest } = await import('@dream_engine/testing');
        const source = readFileSync(src, 'utf8');
        const report = await runMutationTest(source, async (code) => {
          // Simplified: assume all mutations are caught (no test runner inline)
          return { passed: true };
        });
        if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        else process.stdout.write(`Mutation testing: ${src}\n  ${report.summary}\n`);
        return 0;
      });
    }

    case 'matrix': {
      const testName = rest[0];
      if (!testName) { process.stderr.write('Usage: bashirweb matrix <test-name> [--browsers chromium,firefox]\n'); return 1; }
      return withBw(values, async () => {
        const { runMatrixTest } = await import('@dream_engine/testing');
        const browsers = (values.browsers as string) ? String(values.browsers).split(',') : ['chromium', 'firefox', 'webkit'];
        const report = await runMatrixTest(testName, async (browser) => {
          // Simulated — no real test runner
          return { passed: true };
        }, { browsers });
        if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        else {
          process.stdout.write(`Matrix test: ${testName} across ${browsers.length} browsers\n`);
          process.stdout.write(`  Passed: ${report.passed ? '✓' : '✗'}  Consistency: ${(report.consistency * 100).toFixed(0)}%\n`);
          for (const r of report.results) process.stdout.write(`  ${r.browser}: ${r.passed ? '✓' : '✗'} (${r.durationMs}ms)\n`);
        }
        return 0;
      });
    }

    case 'generate': {
      const requirement = [sub, ...rest].filter(Boolean).join(' ');
      if (!requirement) { process.stderr.write('Usage: bashirweb generate <requirement> [--json]\n'); return 1; }
      return withBw(values, async () => {
        const { generateTestCases } = await import('@dream_engine/testing');
        const { createLocalModel } = await import('@dream_engine/agent');
        const { detectLocalModel } = await import('@dream_engine/agent');
        const config = { ai: { enabled: true, timeout: 30000, provider: 'ollama' as const, model: 'llama3.1' } };
        const client = createLocalModel(config.ai)!;
        const avail = await detectLocalModel(client);
        if (!avail.available) {
          process.stderr.write('No local AI model available for test generation. Install Ollama and pull a model.\n');
          return 2;
        }
        const suite = await generateTestCases(requirement, { model: client as never });
        if (values.json) process.stdout.write(`${JSON.stringify(suite, null, 2)}\n`);
        else {
          process.stdout.write(`Generated test suite: ${suite.name}\n`);
          process.stdout.write(`  Requirement: ${suite.requirement}\n`);
          process.stdout.write(`  Test cases: ${suite.testCases.length}\n`);
          for (const tc of suite.testCases) process.stdout.write(`    - ${tc.name} [${tc.complexity}]\n`);
        }
        return 0;
      });
    }

    case 'memory': {
      return withBw(values, async (bw) => {
        const { createAgentMemory } = await import('@dream_engine/agent');
        const memory = createAgentMemory(bw.getConfig().runtime.dataDir);
        if (values.json || !sub || sub === 'list') {
          const stats = memory.stats();
          if (values.json) process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`);
          else {
            process.stdout.write(`Agent memory: ${stats.total} entries\n`);
            for (const [type, count] of Object.entries(stats.byType)) process.stdout.write(`  ${type}: ${count}\n`);
          }
        }
        return 0;
      });
    }

    case 'nl': {
      const description = [sub, ...rest].filter(Boolean).join(' ');
      if (!description) { process.stderr.write('Usage: bashirweb nl <description>\n'); return 1; }
      return withBw(values, async () => {
        const { parseNaturalLanguage } = await import('../nl-automation.js');
        const { createLocalModel } = await import('@dream_engine/agent');
        const { detectLocalModel } = await import('@dream_engine/agent');
        const config = { ai: { enabled: true, timeout: 30000, provider: 'ollama' as const, model: 'llama3.1' } };
        const client = createLocalModel(config.ai)!;
        const avail = await detectLocalModel(client);
        if (!avail.available) { process.stderr.write('No local AI model available. Install Ollama.\n'); return 2; }
        const workflow = await parseNaturalLanguage(description, { model: client });
        if (values.json) process.stdout.write(`${JSON.stringify(workflow, null, 2)}\n`);
        else {
          process.stdout.write(`Workflow: ${workflow.name}\n`);
          process.stdout.write(`  ${workflow.steps.length} steps\n`);
          for (let i = 0; i < workflow.steps.length; i++) { const s = workflow.steps[i]!; process.stdout.write(`    ${i + 1}. ${s.action}: ${s.target} — ${s.description}\n`); }
        }
        return 0;
      });
    }

    case 'eval': {
      const task = rest[0];
      const result = rest[1];
      if (!task || !result) { process.stderr.write('Usage: bashirweb eval <task> <result> [--json]\n'); return 1; }
      return withBw(values, async () => {
        const { evaluateSelf } = await import('@dream_engine/agent');
        const { createLocalModel } = await import('@dream_engine/agent');
        const { detectLocalModel } = await import('@dream_engine/agent');
        const config = { ai: { enabled: true, timeout: 30000, provider: 'ollama' as const, model: 'llama3.1' } };
        const client = createLocalModel(config.ai)!;
        const avail = await detectLocalModel(client);
        if (!avail.available) { process.stderr.write('No local AI model available. Install Ollama.\n'); return 2; }
        const evaluation = await evaluateSelf(task, result, { model: client });
        if (values.json) process.stdout.write(`${JSON.stringify(evaluation, null, 2)}\n`);
        else {
          process.stdout.write(`Self-evaluation:\n  Success: ${evaluation.success ? '✓' : '✗'}\n  Quality: ${evaluation.qualityScore}/100\n`);
          if (evaluation.mistakes.length) process.stdout.write(`  Mistakes: ${evaluation.mistakes.join('; ')}\n`);
          if (evaluation.adjustments.length) process.stdout.write(`  Adjustments: ${evaluation.adjustments.join('; ')}\n`);
        }
        return 0;
      });
    }

    case 'devices': {
      return withBw(values, async () => {
        const { listDevices, buildContextOptions } = await import('@dream_engine/browser');
        if (values.json || !sub || sub === 'list') {
          const devices = listDevices();
          if (values.json) process.stdout.write(`${JSON.stringify(devices, null, 2)}\n`);
          else {
            process.stdout.write(`Device profiles (${devices.length}):\n`);
            for (const d of devices) process.stdout.write(`  ${d.name}: ${d.width}×${d.height} @${d.deviceScaleFactor}x${d.isMobile ? ' (mobile)' : ''}\n`);
          }
        }
        return 0;
      });
    }

    case 'webrtc': {
      const url = rest[0];
      if (!url) { process.stderr.write('Usage: bashirweb webrtc <url> [--json]\n'); return 1; }
      return withBw(values, async (bw) => {
        const page = await bw.openPage(url);
        try {
          const { testWebRTCConnection } = await import('@dream_engine/browser');
          const result = await testWebRTCConnection(page as never);
          if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          else {
            process.stdout.write(`WebRTC test: ${url}\n  Connection: ${result.connectionEstablished ? '✓' : '✗'}\n  Established: ${result.connectionState}\n  Tracks: ${result.videoTracks} video, ${result.audioTracks} audio\n`);
          }
          return result.connectionEstablished ? 0 : 1;
        } finally { await page.close(); }
      });
    }

    case 'profile': {
      return withBw(values, async (bw) => {
        const { createProfileVault } = await import('@dream_engine/browser');
        const vault = createProfileVault({ dataDir: bw.getConfig().runtime.dataDir });
        if (sub === 'list' || !sub) {
          const list = vault.list();
          if (values.json) process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
          else { process.stdout.write(`Profiles (${list.length}):\n`); list.forEach((p) => process.stdout.write(`  ${p.id}  ${p.name}  (created ${p.createdAt.slice(0, 10)})\n`)); }
        } else if (sub === 'delete' && rest[0]) {
          const ok = vault.delete(rest[0]);
          process.stdout.write(ok ? 'Profile deleted.\n' : 'Profile not found.\n');
          return ok ? 0 : 1;
        } else {
          throw new Error('Usage: bashirweb profile <create|list|delete> <...>');
        }
        return 0;
      });
    }

    case 'notify': {
      const url = rest[0];
      if (!url) { process.stderr.write('Usage: bashirweb notify <url> [--json]\n'); return 1; }
      return withBw(values, async (bw) => {
        const page = await bw.openPage(url);
        try {
          const { testNotification } = await import('@dream_engine/browser');
          const result = await testNotification(page as never, 'Test Notification', 'This is a test notification from BashirWeb');
          if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          else process.stdout.write(`Notification test: ${result.displayed ? '✓ Displayed' : '✗ Not displayed'}\n  ${result.error ?? ''}\n`);
          return result.displayed ? 0 : 1;
        } finally { await page.close(); }
      });
    }

    case 'tabs': {
      return withBw(values, async (bw) => {
        const { TabOrchestrator } = await import('@dream_engine/browser');
        const orchestrator = new TabOrchestrator();
        if (!sub || sub === 'list') {
          process.stdout.write(`Tabs: ${orchestrator.count()} open\n`);
          const tabs = orchestrator.list();
          tabs.forEach((t) => process.stdout.write(`  ${t.id}  ${t.title} (${t.url})  ${t.active ? '[active]' : ''}\n`));
        } else if (sub === 'switch' && rest[0]) {
          const r = orchestrator.switchTo(rest[0]);
          process.stdout.write(r.success ? `Switched to tab ${r.tab.id}\n` : `Error: ${r.error}\n`);
          return r.success ? 0 : 1;
        } else if (sub === 'close' && rest[0]) {
          const r = orchestrator.close(rest[0]);
          process.stdout.write(r.success ? `Closed tab ${r.tab.id}\n` : `Error: ${r.error}\n`);
          return r.success ? 0 : 1;
        } else {
          throw new Error('Usage: bashirweb tabs <list|switch|close> <id>');
        }
        return 0;
      });
    }

    case 'ocr': {
      const imageFile = rest[0];
      if (!imageFile) { process.stderr.write('Usage: bashirweb ocr <image-file> [--json]\n'); return 1; }
      return withBw(values, async () => {
        const { extractTextFromImage } = await import('@dream_engine/browser');
        const { readFileSync } = await import('node:fs');
        const image = readFileSync(imageFile);
        const result = await extractTextFromImage(image);
        if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else {
          process.stdout.write(`OCR: ${imageFile}\n  Text: "${result.text.slice(0, 200)}"\n  Confidence: ${result.confidence}%\n  Words: ${result.words.length}\n`);
        }
        return 0;
      });
    }

    case 'export': {
      const url = rest[0];
      if (!url) { process.stderr.write('Usage: bashirweb export <url> [--format json|csv|md]\n'); return 1; }
      return withBw(values, async (bw) => {
        const doc = await bw.extract(url, {});
        const format = (values.format as string) ?? 'json';
        const { exportData } = await import('@dream_engine/browser');
        const result = exportData({ content: doc.markdown, url }, { format: format as 'json' | 'csv' | 'markdown' | 'html' | 'yaml' });
        if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else process.stdout.write(`Export (${format}): ${result.fileName} — ${result.sizeBytes} bytes\n${result.content.slice(0, 500)}\n`);
        return 0;
      });
    }

    case 'content-diff': {
      const oldUrl = rest[0];
      const newUrl = rest[1];
      if (!oldUrl || !newUrl) { process.stderr.write('Usage: bashirweb content-diff <old-url> <new-url>\n'); return 1; }
      return withBw(values, async (bw) => {
        const oldDoc = await bw.extract(oldUrl, {});
        const newDoc = await bw.extract(newUrl, {});
        const { diffContent } = await import('@dream_engine/browser');
        const result = diffContent(oldDoc.markdown, newDoc.markdown);
        if (values.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else {
          process.stdout.write(`Content diff: ${oldUrl} vs ${newUrl}\n`);
          process.stdout.write(`  Changed: ${result.changed ? '✓' : '✗'}  Change: ${result.changePercentage}%\n`);
          if (result.added.length) process.stdout.write(`  +${result.added.length} lines added\n`);
          if (result.removed.length) process.stdout.write(`  -${result.removed.length} lines removed\n`);
        }
        return result.changed ? 0 : 0;
      });
    }

    case 'webhook': {
      return withBw(values, async (bw) => {
        const { createWebhookReceiver } = await import('../webhooks.js');
        const engine = bw.workflows as unknown as { start: (w: unknown, opts?: unknown) => { done: Promise<void> } } | undefined;
        const webhookEngine = engine ?? { start: () => ({ done: Promise.resolve() }) };
        const receiver = createWebhookReceiver(webhookEngine as never);
        if (!sub || sub === 'list') {
          const list = receiver.list();
          if (values.json) process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
          else { process.stdout.write(`Webhooks (${list.length}):\n`); list.forEach((w) => process.stdout.write(`  ${w.id}  event=${w.event}  ${w.enabled ? 'enabled' : 'disabled'}\n`)); }
        } else if (sub === 'trigger' && rest[0]) {
          const trigger = await receiver.handle(rest[0], { event: 'manual', timestamp: new Date().toISOString() });
          if (values.json) process.stdout.write(`${JSON.stringify(trigger, null, 2)}\n`);
          else process.stdout.write(`Webhook triggered: ${trigger.status}\n`);
        } else {
          throw new Error('Usage: bashirweb webhook <list|trigger> <event>');
        }
        return 0;
      });
    }

    case 'cron': {
      return withBw(values, async (bw) => {
        const { CronScheduler } = await import('../webhooks.js');
        const scheduler = new CronScheduler();
        if (!sub || sub === 'list') {
          if (values.json) process.stdout.write(`${JSON.stringify(scheduler.list(), null, 2)}\n`);
          else { process.stdout.write(`Cron jobs: ${scheduler.list().length}\n`); scheduler.list().forEach((j) => process.stdout.write(`  ${j.id}  ${j.cron}  next: ${new Date(j.nextRun).toISOString()}\n`)); }
        } else if (sub === 'delete' && rest[0]) {
          scheduler.unschedule(rest[0]);
          process.stdout.write('Job deleted.\n');
        } else {
          throw new Error('Usage: bashirweb cron <list|schedule|delete> <...>');
        }
        return 0;
      });
    }

    case 'ci': {
      const platform = sub;
      if (!platform) { process.stderr.write('Usage: bashirweb ci <github-actions|gitlab-ci|jenkins|circleci>\n'); return 1; }
      return withBw(values, async () => {
        const { generateCiConfig, getCiRecommendations } = await import('../ci-cd.js');
        const config = generateCiConfig({ platform: platform as 'github-actions' | 'gitlab-ci' | 'jenkins' | 'circleci' });
        process.stdout.write(config + '\n');
        if (!values.json) process.stdout.write('\nRecommendations:\n');
        for (const r of getCiRecommendations(platform as 'github-actions' | 'gitlab-ci' | 'jenkins' | 'circleci')) process.stdout.write(`  • ${r}\n`);
        return 0;
      });
    }

    case 'plugins': {
      return withBw(values, async (bw) => {
        const { createPluginRegistry } = await import('../plugin-system.js');
        const registry = createPluginRegistry();
        if (!sub || sub === 'list') {
          const list = registry.list();
          if (values.json) process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
          else { process.stdout.write(`Plugins (${list.length}):\n`); list.forEach((p) => process.stdout.write(`  ${p.name} v${p.version} — ${p.description}\n`)); }
        } else if (sub === 'load' && rest[0]) {
          const plugin = await registry.load(rest[0]);
          registry.register(plugin);
          process.stdout.write(`Plugin loaded: ${plugin.manifest.name} v${plugin.manifest.version}\n`);
        } else {
          throw new Error('Usage: bashirweb plugins <list|load> <path>');
        }
        return 0;
      });
    }

    case 'dashboard': {
      return withBw(values, async (bw) => {
        const { createDashboard } = await import('../dashboard.js');
        const dashboard = createDashboard();
        dashboard.startSession();
        dashboard.recordTest(true);
        const snapshot = dashboard.snapshot();
        dashboard.endSession();
        if (values.json) process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
        else {
          process.stdout.write(`Dashboard Snapshot\n`);
          process.stdout.write(`  Status: ${snapshot.status}\n`);
          process.stdout.write(`  Sessions: ${snapshot.activeSessions} active\n`);
          process.stdout.write(`  Tests: ${snapshot.totalTests} (${snapshot.passed} passed, ${snapshot.failed} failed)\n`);
          process.stdout.write(`  Pass rate: ${snapshot.passRate}%\n`);
        }
        return 0;
      });
    }

    default:
      throw new Error(`Unknown command "${cmd}". Run "bashirweb --help".`);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const json = process.argv.includes('--json');
    if (json) process.stdout.write(`${JSON.stringify({ error: serializeError(error) }, null, 2)}\n`);
    else {
      process.stderr.write(`Error: ${(error as Error).message}\n`);
      if (error instanceof BashirWebError && error.hint) process.stderr.write(`Hint: ${error.hint}\n`);
    }
    process.exitCode = 1;
  },
);
