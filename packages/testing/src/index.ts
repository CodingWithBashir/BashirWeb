/**
 * `@bashirweb/testing` — the BashirWeb test framework.
 *
 * Playwright-compatible API: `test()` with describe/hooks/modifiers, `expect()`
 * with generic and auto-retrying web matchers, fixtures, project configuration
 * and CLI-ready reporters.
 *
 * @example
 * ```ts
 * import { test, expect } from '@bashirweb/testing';
 *
 * test('renders the header', async ({ page }) => {
 *   await page.goto('https://example.com');
 *   await expect(page.locator('h1')).toHaveText('Example Domain');
 * });
 * ```
 */
export { test, extendTest, beginFile, collectFile, createTestInfo, runWithInfo, currentRuntimeInfo, effectiveTimeout } from './registry.js';
export type { TestApi, RegistrationContext } from './registry.js';

export { expect, poll, toPass, extendExpect, setAmbientExpectTimeout, setAmbientTestTitle, AssertionError } from './expect.js';
export type { Expectation, MatcherResult } from './expect.js';

export { createFixturePool } from './fixtures.js';
export type { FixturePool } from './fixtures.js';

export { createBrowserFixtures, disposeBrowserHost } from './browser-fixtures.js';
export type { BrowserFixtureOptions } from './browser-fixtures.js';

export { runTests } from './runner.js';
export type { RunTestsOptions } from './runner.js';

export {
  resolveTestConfig,
  resolveFromBase,
  TEST_DEFAULTS,
} from './config.js';
export type { ResolveTestConfigOptions } from './config.js';

export {
  discoverFiles,
  projectForFile,
  resolveProjects,
  projectRoot,
  fileToUrl,
} from './discovery.js';
export type { DiscoveredFile } from './discovery.js';

export {
  createReporters,
  ListReporter,
  DotReporter,
  JsonReporter,
  HtmlReporter,
  JUnitReporter,
  TerminalReporter,
} from './reporters/index.js';
export type { Reporter, ReporterContext } from './reporters/index.js';

export type {
  TestStatus,
  TestStep,
  Attachment,
  TestErrorInfo,
  TestInfo,
  TestResult,
  TestOptions,
  FixtureScope,
  FixtureFn,
  FixtureDef,
  FixtureMap,
  TestBody,
  HookBody,
  SuiteHooks,
  Suite,
  TestCase,
  TestProjectConfig,
  WebServerConfig,
  TestConfig,
  TestRuntimeConfig,
  RunSummary,
  RunOptions,
} from './types.js';
