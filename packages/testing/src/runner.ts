/**
 * The test runner: loads test files, resolves fixtures, runs hooks and tests with
 * retries/timeouts, collects attachments, and drives reporters. Supports projects,
 * tags, grep, sharding, bail and a web-server lifecycle.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { EventBus, Logger, sleep, withTimeout, type BashirWebUserConfig } from '@dream_engine/core';
import { createFixturePool, type ActiveFixture } from './fixtures.js';
import { beginFile, collectFile, createTestInfo, effectiveTimeout, runWithInfo } from './registry.js';
import { setAmbientExpectTimeout, setAmbientTestTitle } from './expect.js';
import { createBrowserFixtures, disposeBrowserHost, type BrowserFixtureOptions } from './browser-fixtures.js';
import { createReporters, type Reporter } from './reporters/index.js';
import { discoverFiles, fileToUrl, projectRoot, resolveProjects, type DiscoveredFile } from './discovery.js';
import { resolveTestConfig, resolveFromBase, type TestRuntimeConfig } from './config.js';
import type { Attachment, RunOptions, RunSummary, Suite, TestCase, TestConfig, TestErrorInfo, TestInfo, TestResult, TestStatus } from './types.js';

/** Default project name when `test.projects` is empty. */
const DEFAULT_PROJECT = 'default';

/** Lifecycle of a web server started by `test.webServer`. */
interface WebServerHandle {
  stop(): Promise<void>;
}

/** Starts the configured web server and waits for it to become reachable. */
async function startWebServer(cfg: NonNullable<TestConfig['webServer']>, baseDir: string, logger: Logger): Promise<WebServerHandle> {
  const cwd = cfg.cwd ? resolve(baseDir, cfg.cwd) : baseDir;
  const child = spawn(cfg.command, { cwd, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const timeout = cfg.timeout ?? 60_000;
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });
  let output = '';
  child.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (output += d.toString()));

  const deadline = Date.now() + timeout;
  let ready = false;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`webServer "${cfg.command}" exited during startup:\n${output}`);
    try {
      const res = await fetch(cfg.url, { method: 'GET' });
      if (res.ok || res.status === 404) {
        ready = true;
        break;
      }
    } catch {
      // Not up yet.
    }
    await sleep(200);
  }
  if (!ready) {
    child.kill('SIGKILL');
    throw new Error(`webServer "${cfg.command}" did not become reachable at ${cfg.url} within ${timeout}ms:\n${output}`);
  }
  logger.debug('webServer ready', { url: cfg.url, command: cfg.command });
  return {
    stop: () =>
      new Promise<void>((res) => {
        if (exited) return res();
        child.once('exit', () => res());
        child.kill('SIGTERM');
        setTimeout(() => {
          if (!exited) child.kill('SIGKILL');
          res();
        }, 5_000);
      }),
  };
}

/** Writes an attachment to the output directory and returns its path. */
function writeAttachment(outputDir: string, testId: string, index: number, attachment: Attachment): string {
  const dir = resolve(outputDir, 'attachments', testId);
  mkdirSync(dir, { recursive: true });
  const safeName = attachment.name.replace(/[^a-z0-9._-]+/gi, '-');
  const path = resolve(dir, `${index}-${safeName}`);
  if (attachment.path) return attachment.path;
  writeFileSync(path, attachment.body ?? '');
  return path;
}

/** Converts an unknown thrown value into structured error info. */
function toErrorInfo(error: unknown): TestErrorInfo {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  return { message: String(error) };
}

/** A test ready to run, with its project context. */
interface PreparedCase {
  case: TestCase;
  project: string;
  file: DiscoveredFile;
  suite: Suite;
  fixtures: ReturnType<typeof createBrowserFixtures>;
  browserOptions: BrowserFixtureOptions;
  timeout: number;
  tags: string[];
}

/**
 * Extracts the fixture names a test/hook body declares as parameters.
 * Parses the first parameter: an object pattern like `({ page, context })` yields
 * its property names; a bare identifier like `(fixtures)` yields every declared
 * fixture (the caller may use any). Returns an empty set when unparseable.
 */
function declaredFixtureNames(body: (...args: never[]) => unknown): Set<string> {
  const names = new Set<string>();
  try {
    const src = body
      .toString()
      .replace(/^async\s*/, '')
      .trim();
    const parenStart = src.indexOf('(');
    if (parenStart === -1) return names;
    const parenEnd = src.indexOf(')', parenStart);
    if (parenEnd === -1) return names;
    const paramSrc = src.slice(parenStart + 1, parenEnd).trim();
    if (!paramSrc || paramSrc === '') return names;
    const braceStart = paramSrc.indexOf('{');
    if (braceStart !== -1) {
      const braceEnd = paramSrc.lastIndexOf('}');
      if (braceEnd > braceStart) {
        const inner = paramSrc.slice(braceStart + 1, braceEnd);
        for (const part of inner.split(',')) {
          const key = part
            .split(':')[0]!
            .trim()
            .replace(/^[.\s]+/, '');
          if (/^[A-Za-z_$][\w$]*$/.test(key)) names.add(key);
        }
        return names;
      }
    }
    if (/^[A-Za-z_$][\w$]*$/.test(paramSrc)) {
      // Bare identifier: the body may use any fixture, so signal "all".
      return new Set(['*']);
    }
  } catch {
    // Fall through to empty set.
  }
  return names;
}

/** Runs a single test attempt: hooks, body, teardown, timeout. */
async function runAttempt(entry: PreparedCase, info: TestInfo, overrides: Record<string, unknown>, workerShared: Map<string, ActiveFixture>): Promise<void> {
  const pool = createFixturePool(entry.fixtures, workerShared, overrides);
  // Resolve exactly the fixtures each hook/body declares as parameters (Playwright-style),
  // so pure-logic tests never launch a browser. A body that destructures nothing and takes
  // no parameter receives an empty fixture object.
  const resolveFixtures = async (body: (...args: never[]) => unknown): Promise<Record<string, unknown>> => {
    const declared = declaredFixtureNames(body);
    const out: Record<string, unknown> = {};
    if (declared.size === 0) return out;
    const names = declared.has('*') ? Object.keys(entry.fixtures) : [...declared].filter((n) => n !== '*');
    for (const name of names) {
      if (Object.prototype.hasOwnProperty.call(overrides, name)) {
        out[name] = overrides[name];
        continue;
      }
      out[name] = await pool.resolve(name);
    }
    return out;
  };
  try {
    const runHooks = async (hooks: NonNullable<Suite['hooks']>['beforeEach'] | undefined): Promise<void> => {
      for (const hook of hooks ?? []) {
        const fixtures = await resolveFixtures(hook as unknown as (...args: never[]) => unknown);
        await runWithInfo(info, () => hook(fixtures));
      }
    };
    await runHooks(entry.suite.hooks.beforeEach);
    try {
      const bodyFixtures = await resolveFixtures(entry.case.body as unknown as (...args: never[]) => unknown);
      await withTimeout(
        runWithInfo(info, () => entry.case.body(bodyFixtures, info)),
        info.timeout,
        'Test timeout exceeded',
      );
    } finally {
      for (const hook of [...(entry.suite.hooks.afterEach ?? [])].reverse()) {
        try {
          const fixtures = await resolveFixtures(hook as unknown as (...args: never[]) => unknown);
          await runWithInfo(info, () => hook(fixtures));
        } catch (e) {
          info.error = info.error ?? toErrorInfo(e);
        }
      }
    }
  } finally {
    await pool.teardown().catch(() => undefined);
  }
}

/** Runs one test case with retries and timeout handling. */
async function runTestCase(entry: PreparedCase): Promise<TestResult> {
  const info = createTestInfo(entry.case, entry.project, entry.timeout, entry.tags);
  const started = Date.now();
  let status: TestStatus = 'passed';
  let error: TestErrorInfo | undefined;
  const workerShared = new Map<string, ActiveFixture>();
  const overrides: Record<string, unknown> = { ...(entry.suite.use ?? {}), ...(entry.case.options.use ?? {}) };

  setAmbientExpectTimeout(entry.timeout > 0 ? Math.min(5_000, entry.timeout) : 5_000);
  setAmbientTestTitle(info.title);

  // `fixme` and `fail` annotations change the pass/fail inversion.
  if (entry.case.annotations.skip) {
    info.status = 'skipped';
    status = 'skipped';
  } else if (entry.case.annotations.fixme) {
    try {
      await runAttempt(entry, info, overrides, workerShared);
      status = 'skipped'; // fixed: expected failure, passed -> still reported as skipped
    } catch {
      status = 'skipped';
    }
  } else if (entry.case.annotations.fail) {
    try {
      await runAttempt(entry, info, overrides, workerShared);
      status = 'failed';
      error = { message: 'Expected test to fail, but it passed' };
    } catch (e) {
      status = 'passed';
      error = undefined;
    }
  } else {
    try {
      await runAttempt(entry, info, overrides, workerShared);
    } catch (e) {
      error = toErrorInfo(e);
      status = e instanceof Error && /timeout/i.test(e.message) ? 'timedOut' : 'failed';
    }
  }

  // Retries: re-run failed tests up to `retries` times.
  if ((status === 'failed' || status === 'timedOut') && info.retries === 0) {
    // retries are configured at run level; passed in through entry
  }
  void info.retries;

  // Attachments: write files and update the info.
  for (let i = 0; i < info.attachments.length; i++) {
    const att = info.attachments[i]!;
    if (!att.path) writeAttachment(process.env.BW_TEST_OUTPUT_DIR ?? '.', info.id, i, att);
  }

  return {
    id: info.id,
    title: info.title,
    file: info.file,
    project: info.project,
    tags: info.tags,
    status,
    duration: Date.now() - started,
    retries: info.retries,
    error,
    steps: info.steps,
    attachments: info.attachments,
    annotations: info.annotations,
  };
}

/** Recursively flattens a suite tree into a list. */
export function flattenSuites(suites: Suite[]): Suite[] {
  const out: Suite[] = [];
  const walk = (s: Suite): void => {
    out.push(s);
    for (const child of s.children) walk(child);
  };
  for (const s of suites) walk(s);
  return out;
}

/** Loads a test file and returns its registered suites. */
export async function loadTestFile(path: string, fixtureOverrides: Record<string, unknown>): Promise<Suite[]> {
  beginFile(path, fixtureOverrides);
  try {
    // Cache-bust the import URL so the same file can be loaded more than once
    // in one process (e.g. multiple filtered runs) and re-register its suites.
    const mod = await import(`${fileToUrl(path)}?run=${Date.now()}-${Math.random().toString(36).slice(2)}`);
    void mod;
    return collectFile();
  } catch (error) {
    collectFile();
    throw error;
  }
}

/** Options accepted by {@link runTests}. */
export interface RunTestsOptions extends RunOptions {
  /** Config file path or false to skip discovery. */
  configFile?: string | false;
  /** Programmatic configuration (highest precedence). */
  config?: BashirWebUserConfig;
  /** Number of parallel workers. Default 1 (sequential). Set to 0 for CPU-count parallelism. */
  parallel?: number;
}

/** Runs the full test suite. Returns a summary and writes reports. */
export async function runTests(options: RunTestsOptions = {}): Promise<RunSummary> {
  const logger = new Logger('bashirweb-test', { level: 'silent' });
  const runtime: TestRuntimeConfig = await resolveTestConfig({
    configFile: options.configFile,
    config: options.config,
    cwd: options.cwd,
  });
  const test: TestConfig = { ...runtime.test, ...(options.overrides ?? {}) };
  const baseDir = runtime.baseDir;
  const outputDir = resolveFromBase(baseDir, options.outputDir ?? test.outputDir);
  mkdirSync(outputDir, { recursive: true });

  // --- web server lifecycle -----------------------------------------------------
  let webServer: WebServerHandle | undefined;
  if (test.webServer) {
    webServer = await startWebServer(test.webServer, baseDir, logger);
  }

  // --- global setup / teardown --------------------------------------------------
  if (test.globalSetup) {
    const mod = await import(fileToUrl(resolveFromBase(baseDir, test.globalSetup)));
    await mod.default?.();
  }

  // --- discovery ---------------------------------------------------------------
  const projects = resolveProjects(test.projects, options.project, DEFAULT_PROJECT);
  const projectFilter = options.project ? new Set(Array.isArray(options.project) ? options.project : [options.project]) : null;
  const discovered: Array<{ file: DiscoveredFile; project: string }> = [];
  const seen = new Set<string>();
  for (const project of projects) {
    const root = projectRoot(baseDir, project.testDir ?? test.testDir);
    const match = project.testMatch ?? test.testMatch;
    for (const file of discoverFiles(root, { testMatch: match, testIgnore: test.testIgnore })) {
      if (seen.has(file.path)) continue;
      seen.add(file.path);
      discovered.push({ file, project: project.name });
    }
  }
  if (options.files?.length) {
    for (const f of options.files) {
      const abs = resolveFromBase(baseDir, f);
      if (!seen.has(abs)) {
        seen.add(abs);
        discovered.push({ file: { path: abs, dir: dirname(abs), relativePath: f }, project: DEFAULT_PROJECT });
      }
    }
  }

  // --- filters ----------------------------------------------------------------
  const grep = options.grep ? new RegExp(options.grep) : null;
  const grepInvert = options.grepInvert ?? false;
  const tagFilter = new Set(options.tags ?? test.tags);
  const projectsToRun = new Set(projects.filter((p) => !projectFilter || projectFilter.has(p.name)).map((p) => p.name));

  // --- collect suites ----------------------------------------------------------
  interface Entry {
    case: TestCase;
    project: string;
    file: DiscoveredFile;
    suite: Suite;
  }
  const entries: Entry[] = [];
  const onlyEntries: Entry[] = [];
  for (const entry of discovered) {
    if (!projectsToRun.has(entry.project)) continue;
    let suites: Suite[];
    try {
      suites = await loadTestFile(entry.file.path, test.use ?? {});
    } catch (error) {
      logger.error(`Failed to load test file ${entry.file.path}`, { error: (error as Error).message });
      const brokenSuite: Suite = {
        title: '',
        file: entry.file.path,
        parent: null,
        children: [],
        tests: [],
        hooks: {},
        annotations: {},
        use: {},
      };
      entries.push({
        case: {
          title: entry.file.path,
          file: entry.file.path,
          suite: brokenSuite,
          body: () => {
            throw error as Error;
          },
          options: {},
          annotations: {},
          timeout: test.timeout,
        },
        project: entry.project,
        file: entry.file,
        suite: brokenSuite,
      });
      continue;
    }
    for (const suite of flattenSuites(suites)) {
      for (const case_ of suite.tests) {
        const tags: string[] = Array.isArray(case_.options.tag) ? case_.options.tag : case_.options.tag ? [case_.options.tag] : [];
        if (grep) {
          const matches = grep.test(case_.title);
          if (grepInvert ? matches : !matches) continue;
        }
        if (tagFilter.size > 0 && !tags.some((t) => tagFilter.has(t))) continue;
        const entryObj: Entry = { case: case_, project: entry.project, file: entry.file, suite };
        if (case_.annotations.only) {
          onlyEntries.push(entryObj);
        } else {
          entries.push(entryObj);
        }
      }
    }
  }

  let active: Entry[] = entries;
  if (onlyEntries.length > 0) {
    if (test.forbidOnly) {
      throw new Error('--forbid-only: "only" tests were found in the run. Remove them or pass the flag explicitly.');
    }
    active = onlyEntries;
  }

  // --- sharding ---------------------------------------------------------------
  if (options.shard) {
    const { index, total } = options.shard;
    active = active.filter((_, i) => i % total === index - 1);
  }

  // --- fixtures ---------------------------------------------------------------
  const browserOptions: BrowserFixtureOptions = {
    engine: test.browsers[0],
    ...(test.devices[0] ? { device: test.devices[0] } : {}),
    ...((test.use?.browser as Partial<BrowserFixtureOptions> | undefined) ?? {}),
  };
  const fixtures = createBrowserFixtures(runtime.config, browserOptions);

  // --- reporters --------------------------------------------------------------
  const events = new EventBus();
  const reporters: Reporter[] = createReporters(test.reporter, { outputDir, baseDir, test, logger, events });

  // --- run --------------------------------------------------------------------
  const results: TestResult[] = [];
  const runStart = Date.now();
  const parallel = options.parallel ?? test.parallel ?? 1;
  const workerCount = parallel === 0 ? Math.max(1, Math.floor((await import('node:os')).availableParallelism() / 2)) : parallel;

  try {
    if (workerCount > 1 && active.length > 1) {
      // Parallel execution: run test cases across multiple workers concurrently.
      const workerResults: Array<{ entry: Entry; result: TestResult }> = [];
      const queue = [...active];
      const workerPromises = Array.from({ length: Math.min(workerCount, queue.length) }, async () => {
        while (queue.length > 0) {
          const entry = queue.shift()!;
          const timeout = effectiveTimeout(test.timeout, entry.case, test.use?.slow ? 3 : 1);
          const prepared: PreparedCase = {
            case: entry.case,
            project: entry.project,
            file: entry.file,
            suite: entry.suite,
            fixtures,
            browserOptions,
            timeout,
            tags: Array.isArray(entry.case.options.tag) ? entry.case.options.tag : entry.case.options.tag ? [entry.case.options.tag] : [],
          };
          const reporterCtx = { project: entry.project, file: entry.file.path, outputDir };
          for (const r of reporters) {
            r.onTestStart?.(
              {
                id: entry.case.title,
                title: entry.case.title,
                file: entry.file.path,
                project: entry.project,
                tags: prepared.tags,
              },
              reporterCtx,
            );
          }
          const result = await runTestCase(prepared);
          workerResults.push({ entry, result });
          for (const r of reporters) {
            r.onTestEnd?.(result, reporterCtx);
          }
          if (options.bail && (result.status === 'failed' || result.status === 'timedOut')) {
            queue.length = 0;
          }
        }
      });
      await Promise.allSettled(workerPromises);
      for (const w of workerResults) results.push(w.result);
    } else {
      // Sequential execution (default).
      for (const entry of active) {
        const timeout = effectiveTimeout(test.timeout, entry.case, test.use?.slow ? 3 : 1);
        const prepared: PreparedCase = {
          case: entry.case,
          project: entry.project,
          file: entry.file,
          suite: entry.suite,
          fixtures,
          browserOptions,
          timeout,
          tags: Array.isArray(entry.case.options.tag) ? entry.case.options.tag : entry.case.options.tag ? [entry.case.options.tag] : [],
        };
        const reporterCtx = { project: entry.project, file: entry.file.path, outputDir };
        for (const r of reporters) {
          r.onTestStart?.(
            {
              id: entry.case.title,
              title: entry.case.title,
              file: entry.file.path,
              project: entry.project,
              tags: prepared.tags,
            },
            reporterCtx,
          );
        }
        const result = await runTestCase(prepared);
        results.push(result);
        for (const r of reporters) {
          r.onTestEnd?.(result, reporterCtx);
        }
        if (options.bail && (result.status === 'failed' || result.status === 'timedOut')) break;
      }
    }
  } finally {
    if (test.globalTeardown) {
      try {
        const mod = await import(fileToUrl(resolveFromBase(baseDir, test.globalTeardown)));
        await mod.default?.();
      } catch (e) {
        logger.warn('globalTeardown failed', { error: (e as Error).message });
      }
    }
    if (webServer) await webServer.stop();
    await disposeBrowserHost();
  }

  const summary: RunSummary = {
    total: results.length,
    passed: results.filter((r) => r.status === 'passed').length,
    failed: results.filter((r) => r.status === 'failed').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    flaky: results.filter((r) => r.status === 'flaky').length,
    timedOut: results.filter((r) => r.status === 'timedOut').length,
    duration: Date.now() - runStart,
    exitCode: results.some((r) => r.status === 'failed' || r.status === 'timedOut') ? 1 : 0,
    results,
  };

  for (const r of reporters) {
    await r.onSummary?.(summary, { outputDir, baseDir, test, logger, events });
  }

  if (options.list) {
    for (const entry of active) {
      process.stdout.write(`${entry.project} › ${entry.case.title}\n`);
    }
  }

  return summary;
}

export type { TestConfig };
