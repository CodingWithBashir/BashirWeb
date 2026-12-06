/**
 * Shared types for the BashirWeb Test framework.
 */
import type { BashirWebConfig } from '@dream_engine/core';

/** Status of a single test after execution. */
export type TestStatus = 'passed' | 'failed' | 'skipped' | 'timedOut' | 'interrupted' | 'flaky';

/** A step recorded by `test.step()`. */
export interface TestStep {
  title: string;
  duration: number;
  error?: string;
  location?: { file: string; line: number };
}

/** An attachment saved next to the test results. */
export interface Attachment {
  name: string;
  contentType: string;
  path?: string;
  body?: string;
}

/** Structured error information attached to a failed test. */
export interface TestErrorInfo {
  message: string;
  stack?: string;
  name?: string;
}

/** Per-test metadata handed to the test body, hooks and `test.info()`. */
export interface TestInfo {
  readonly id: string;
  readonly title: string;
  readonly file: string;
  readonly project: string;
  readonly tags: string[];
  timeout: number;
  status: TestStatus;
  duration: number;
  retries: number;
  error?: TestErrorInfo;
  steps: TestStep[];
  attachments: Attachment[];
  annotations: {
    skip?: boolean;
    only?: boolean;
    fixme?: boolean;
    fail?: boolean;
  };
  /** Records an attachment (a file path or inline body). */
  attach(name: string, options: { path?: string; body?: string; contentType?: string }): Promise<void>;
  /** Marks the current test as skipped at runtime. */
  skip(reason?: string): void;
  /** Overrides the timeout for the current test at runtime. */
  setTimeout(ms: number): void;
}

/** Result of one test attempt (a test may have several attempts when retries are configured). */
export interface TestResult {
  id: string;
  title: string;
  file: string;
  project: string;
  tags: string[];
  status: TestStatus;
  duration: number;
  retries: number;
  error?: TestErrorInfo;
  steps: TestStep[];
  attachments: Attachment[];
  annotations: TestInfo['annotations'];
}

/** Options accepted by `test()` and its modifiers. */
export interface TestOptions {
  /** Tags used for filtering (`--tags` / `test.config.tags`). */
  tag?: string | string[];
  /** Per-test timeout in milliseconds (overrides the configured timeout). */
  timeout?: number;
  /** Fixture overrides applied to this test. */
  use?: Record<string, unknown>;
  /** Free-form annotations carried into the report. */
  annotation?: Record<string, unknown>;
}

/** Fixture scope: `worker` fixtures live for the whole worker process, `test` fixtures per test. */
export type FixtureScope = 'test' | 'worker';

/** A fixture function: receives its dependencies, calls `use(value)`, then runs teardown. */
export type FixtureFn<T> = (deps: Record<string, unknown>, use: (value: T) => Promise<void>) => Promise<void>;

/** A fixture definition as accepted by `test.extend()` and `test.use()`. */
export type FixtureDef<T = unknown> = FixtureFn<T> | [FixtureScope, FixtureFn<T>];

/** The full fixture map of a test: fixture name → definition or a plain override value. */
export type FixtureMap = Record<string, FixtureDef | unknown>;

/** A test body receives the resolved fixtures and its TestInfo. */
export type TestBody<F extends FixtureMap = FixtureMap> = (fixtures: { [K in keyof F]: unknown }, info: TestInfo) => Promise<void> | void;

/** A hook body receives the resolved fixtures. */
export type HookBody<F extends FixtureMap = FixtureMap> = (fixtures: { [K in keyof F]: unknown }) => Promise<void> | void;

/** Hooks attached to a suite. */
export interface SuiteHooks<F extends FixtureMap = FixtureMap> {
  beforeAll?: HookBody<F>[];
  afterAll?: HookBody<F>[];
  beforeEach?: HookBody<F>[];
  afterEach?: HookBody<F>[];
}

/** A describe suite: a titled group of tests and nested suites with hooks. */
export interface Suite<F extends FixtureMap = FixtureMap> {
  title: string;
  file: string;
  parent: Suite<F> | null;
  children: Suite<F>[];
  tests: TestCase<F>[];
  hooks: SuiteHooks<F>;
  annotations: { skip?: boolean; only?: boolean; fixme?: boolean };
  use: Record<string, unknown>;
  timeout?: number;
}

/** A registered test case. */
export interface TestCase<F extends FixtureMap = FixtureMap> {
  title: string;
  file: string;
  suite: Suite<F>;
  body: TestBody<F>;
  options: TestOptions;
  annotations: TestInfo['annotations'];
  timeout?: number;
}

/** Project configuration (one entry of `test.projects`). */
export interface TestProjectConfig {
  name: string;
  use?: Record<string, unknown>;
  testDir?: string;
  testMatch?: string[];
  grep?: string;
}

/** Web server configuration (`test.webServer`). */
export interface WebServerConfig {
  command: string;
  url: string;
  timeout?: number;
  reuseExistingServer?: boolean;
  cwd?: string;
}

/** The resolved test configuration (the `test` section of bashirweb.config). */
export interface TestConfig {
  testDir: string;
  testMatch: string[];
  testIgnore: string[];
  timeout: number;
  expectTimeout: number;
  retries: number;
  workers: number;
  fullyParallel: boolean;
  forbidOnly: boolean;
  projects: TestProjectConfig[];
  browsers: Array<'chromium' | 'firefox' | 'webkit'>;
  devices: string[];
  baseURL?: string;
  outputDir: string;
  reporter: string | string[];
  globalSetup?: string;
  globalTeardown?: string;
  webServer?: WebServerConfig;
  storageState?: string;
  tags: string[];
  env: Record<string, string>;
  trace: 'off' | 'on' | 'retain-on-failure';
  screenshot: 'off' | 'on' | 'only-on-failure';
  video: 'off' | 'on' | 'retain-on-failure';
  use: Record<string, unknown>;

  /** Number of parallel workers. Default 1 (sequential). 0 = CPU-count parallelism. */
  parallel?: number;
}

/** The full resolved BashirWeb configuration plus the test section. */
export interface TestRuntimeConfig {
  config: BashirWebConfig;
  test: TestConfig;
  /** Absolute path of the config file that was loaded (undefined for programmatic configs). */
  configFile?: string;
  /** Directory the config file lives in (used to resolve relative paths). */
  baseDir: string;
}

/** Summary of a complete test run. */
export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  timedOut: number;
  duration: number;
  exitCode: number;
  results: TestResult[];
}

/** Options for `runTests()`. */
export interface RunOptions {
  /** Overrides merged over the resolved test config (CLI flags, programmatic use). */
  overrides?: Partial<TestConfig>;
  /** Extra fixture overrides applied to every test (merged over `test.use`). */
  use?: Record<string, unknown>;
  /** Grep filter applied on top of the project grep (regex source). */
  grep?: string;
  /** Invert the grep filter. */
  grepInvert?: boolean;
  /** Only run tests with one of these tags. */
  tags?: string[];
  /** Run only the given project(s). */
  project?: string | string[];
  /** Run only the given files (absolute or relative to baseDir). */
  files?: string[];
  /** Shard the run: `index` of `total` (1-based). */
  shard?: { index: number; total: number };
  /** List discovered tests without running them. */
  list?: boolean;
  /** Stop the run after the first failure. */
  bail?: boolean;
  /** Output directory override. */
  outputDir?: string;
  /** Working directory for config discovery and relative paths. */
  cwd?: string;
  /** Number of parallel workers. Default 1 (sequential). 0 = CPU-count parallelism. */
  parallel?: number;
}
