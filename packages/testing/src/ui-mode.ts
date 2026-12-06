/**
 * UI Mode — interactive test runner UI with live test list and watch mode.
 *
 * Mirrors Playwright's `--ui` flag: launches an interactive terminal UI that
 * shows discovered tests, lets you run them, filter, and watch for changes.
 * In watch mode, the runner re-executes tests when their source files change.
 *
 * @example
 * ```ts
 * const ui = createUiMode({ config: { test: { testDir: './tests' } } });
 * await ui.start();
 * ```
 */
import { EventEmitter } from 'node:events';
import { stat } from 'node:fs';
import { watch, type FSWatcher } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Logger, sleep, type BashirWebUserConfig } from '@dream_engine/core';
import { resolveTestConfig } from './config.js';
import { discoverFiles, fileToUrl, matcher, projectRoot, resolveProjects, type DiscoveredFile } from './discovery.js';
import { loadTestFile, flattenSuites } from './runner.js';
import { runTests, type RunTestsOptions } from './runner.js';
import type { RunSummary } from './types.js';
import type { Suite, TestCase } from './types.js';

/** Events emitted by the UI Mode runner. */
export interface UiModeEvents {
  /** A test file was discovered or re-loaded. */
  'file-loaded': (file: DiscoveredFile) => void;
  /** The test list changed (tests added/removed). */
  'tests-updated': (tests: UiTestEntry[]) => void;
  /** A test run completed. */
  'run-complete': (summary: RunSummary) => void;
  /** Watch mode detected a file change. */
  'file-changed': (path: string) => void;
  /** UI is ready to accept input. */
  ready: () => void;
  /** UI closed. */
  closed: () => void;
}

/** A test entry displayed in the UI. */
export interface UiTestEntry {
  /** Unique ID (file + test title). */
  id: string;
  /** Test title. */
  title: string;
  /** File path. */
  file: string;
  /** Project name. */
  project: string;
  /** Current status (idle, running, passed, failed, etc.). */
  status: 'idle' | 'running' | 'passed' | 'failed' | 'skipped' | 'flaky' | 'timedOut';
  /** Tags applied to the test. */
  tags: string[];
}

/** Options for UI Mode. */
export interface UiModeOptions {
  /** Config file path or false to skip discovery. */
  configFile?: string | false;
  /** Programmatic configuration. */
  config?: BashirWebUserConfig;
  /** Working directory. */
  cwd?: string;
  /** Enable watch mode (re-run on file change). Default: true. */
  watch?: boolean;
  /** Initial grep filter. */
  grep?: string;
  /** Initial tag filter. */
  tags?: string[];
}

/**
 * Interactive test runner UI with live test list and watch mode.
 *
 * Provides a programmatic API for discovering, filtering, running, and
 * watching tests. The UI can be driven from a terminal, an MCP tool, or any
 * programmatic consumer.
 */
export class UiModeRunner extends EventEmitter {
  private logger = new Logger('bashirweb-ui', { level: 'silent' });
  private config: BashirWebUserConfig | undefined;
  private baseDir: string;
  private testDir: string = 'tests';
  private testMatch: string[] = ['**/*.test.ts', '**/*.spec.ts'];
  private testIgnore: string[] = [];
  private tests: UiTestEntry[] = [];
  private watcher: FSWatcher | null = null;
  private watchEnabled: boolean;
  private grepFilter: RegExp | null = null;
  private tagFilter = new Set<string>();
  private running = false;
  private lastSummary: RunSummary | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: UiModeOptions = {}) {
    super();
    this.watchEnabled = options.watch ?? true;
    this.grepFilter = options.grep ? new RegExp(options.grep) : null;
    if (options.tags) this.tagFilter = new Set(options.tags);

    this.config = options.config;
    // resolveTestConfig is async; we do a sync init with a promise pattern
    this.baseDir = options.cwd ?? process.cwd();
  }

  /**
   * Initialises the UI mode by resolving config and discovering tests.
   */
  async init(): Promise<void> {
    const runtime = await resolveTestConfig({
      configFile: this.config ? false : undefined,
      config: this.config,
      cwd: this.baseDir,
    });
    this.baseDir = runtime.baseDir;
    this.config = runtime.config;

    const test = runtime.test;
    this.testDir = resolve(this.baseDir, test.testDir);
    this.testMatch = typeof test.testMatch === 'string' ? [test.testMatch] : test.testMatch ?? ['**/*.test.ts', '**/*.spec.ts'];
    this.testIgnore = typeof test.testIgnore === 'string' ? [test.testIgnore] : test.testIgnore ?? [];

    await this.discoverTests();
    this.emit('ready');

    if (this.watchEnabled) {
      this.startWatch();
    }
  }

  /** Discovers all tests from the configured test directories. */
  async discoverTests(): Promise<UiTestEntry[]> {
    const projects = resolveProjects(this.config?.test?.projects ?? [], undefined, 'default');
    const entries: UiTestEntry[] = [];
    const seen = new Set<string>();

    for (const project of projects) {
      const root = projectRoot(this.baseDir, project.testDir ?? (this.config?.test?.testDir as string | undefined) ?? 'tests');
      const match = project.testMatch ?? this.config?.test?.testMatch ?? ['**/*.test.ts', '**/*.spec.ts'];
      const matchArr = typeof match === 'string' ? [match] : match;
      for (const file of discoverFiles(root, { testMatch: matchArr, testIgnore: this.testIgnore })) {
        if (seen.has(file.path)) continue;
        seen.add(file.path);

        let suites: Suite[] = [];
        try {
          suites = await loadTestFile(file.path, this.config?.test?.use ?? {});
        } catch (error) {
          this.logger.error(`Failed to load ${file.path}`, { error: (error as Error).message });
          continue;
        }

        for (const suite of flattenSuites(suites)) {
          for (const testCase of suite.tests) {
            if (this.grepFilter) {
              if (!this.grepFilter.test(testCase.title)) continue;
            }
            const tags: string[] = Array.isArray(testCase.options.tag) ? testCase.options.tag : testCase.options.tag ? [testCase.options.tag] : [];
            if (this.tagFilter.size > 0 && !tags.some((t) => this.tagFilter.has(t))) continue;
            entries.push({
              id: `${file.path}::${testCase.title}`,
              title: testCase.title,
              file: file.path,
              project: project.name,
              status: 'idle',
              tags,
            });
          }
        }
        this.emit('file-loaded', file);
      }
    }

    this.tests = entries;
    this.emit('tests-updated', entries);
    return entries;
  }

  /** Sets the grep filter and re-discovers tests. */
  setGrep(pattern: string | null): void {
    this.grepFilter = pattern ? new RegExp(pattern) : null;
    this.discoverTests();
  }

  /** Sets the tag filter and re-discovers tests. */
  setTags(tags: string[]): void {
    this.tagFilter = new Set(tags);
    this.discoverTests();
  }

  /** Returns the current list of tests. */
  getTests(): UiTestEntry[] {
    return [...this.tests];
  }

  /** Returns the last run summary. */
  getLastSummary(): RunSummary | null {
    return this.lastSummary;
  }

  /**
   * Runs the selected tests (or all tests if none selected).
   *
   * @param ids Optional list of test IDs to run. Defaults to all.
   */
  async run(ids?: string[]): Promise<RunSummary> {
    this.running = true;
    const selected = ids ? this.tests.filter((t) => ids.includes(t.id)) : this.tests;
    this.updateStatus(selected, 'running');

    const runOptions: RunTestsOptions = {
      configFile: this.config ? false : undefined,
      config: this.config,
      cwd: this.baseDir,
    };

    if (ids && ids.length > 0) {
      const files = [...new Set(this.tests.filter((t) => ids.includes(t.id)).map((t) => t.file))];
      runOptions.files = files;
    }

    const summary = await runTests(runOptions);
    this.lastSummary = summary;
    this.updateStatusFromSummary(summary);
    this.emit('run-complete', summary);
    this.running = false;
    return summary;
  }

  /**
   * Starts watching test files for changes and re-discovers tests.
   */
  startWatch(): void {
    if (this.watcher) return;
    try {
      this.watcher = watch(this.testDir, { recursive: true }, (event, filename) => {
        if (!filename) return;
        const filePath = resolve(this.testDir, filename);
        if (this.testIgnore.some((pat) => matcher(pat).test(filePath))) return;
        this.emit('file-changed', filePath);

        // Debounce: wait 200ms after the last change before re-discovering.
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.discoverTests();
        }, 200);
      });
      this.logger.debug('Watch started', { dir: this.testDir });
    } catch (error) {
      this.logger.warn('Watch failed to start', { error: (error as Error).message });
    }
  }

  /** Stops the file watcher. */
  stopWatch(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }

  /** Closes the UI and stops all background activity. */
  async close(): Promise<void> {
    this.stopWatch();
    this.emit('closed');
  }

  private updateStatus(entries: UiTestEntry[], status: UiTestEntry['status']): void {
    const map = new Map(this.tests.map((t) => [t.id, t]));
    for (const entry of entries) {
      const t = map.get(entry.id);
      if (t) t.status = status;
    }
    this.emit('tests-updated', this.getTests());
  }

  private updateStatusFromSummary(summary: RunSummary): void {
    const map = new Map(this.tests.map((t) => [t.id, t]));
    for (const r of summary.results) {
      const t = map.get(r.title);
      if (t) t.status = r.status as UiTestEntry['status'];
    }
    this.emit('tests-updated', this.getTests());
  }
}

/**
 * Creates and initialises a UI Mode runner.
 *
 * @example
 * ```ts
 * const ui = await createUiMode({ watch: true });
 * ui.on('tests-updated', (tests) => console.log(`${tests.length} tests`));
 * ui.on('run-complete', (s) => console.log(`${s.passed} passed, ${s.failed} failed`));
 * await ui.run();
 * ```
 */
export async function createUiMode(options: UiModeOptions = {}): Promise<UiModeRunner> {
  const ui = new UiModeRunner(options);
  await ui.init();
  return ui;
}
