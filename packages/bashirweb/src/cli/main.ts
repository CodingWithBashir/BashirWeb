#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { VERSION, BashirWebError, CONFIG_FILE_NAMES, serializeError, type BashirWebUserConfig } from '@dream_engine/core';
import { hasFts5, openDatabase } from '@dream_engine/storage';
import type { ArtifactKind } from '@dream_engine/browser';
import { BashirWeb } from '../bashirweb.js';
import { startServer } from '../serve.js';
import { startTraceViewer } from '../trace-viewer.js';
import { BrowserOperator } from '../browser-operator.js';
import { ComputerAgent } from '@dream_engine/computer';
import { MultiAgentOrchestrator, createLocalReasoningModel, detectLocalModel, type AgentCapability } from '@dream_engine/agent';
import { createLocalModel } from '@dream_engine/agent';

const HELP = `bashirweb ${VERSION} — browser automation, search and crawling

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
  features                              List all 30 BashirWeb features
  compare                               BashirWeb vs Playwright comparison table
  a11y <url> [--json]                   Run WCAG accessibility audit on a page
  perf <url> [--json]                   Collect performance metrics (Core Web Vitals)
  diff <baseline.png> <current.png>     Visual diff between two screenshots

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
      process.stdout.write(`${VERSION}\n`);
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
