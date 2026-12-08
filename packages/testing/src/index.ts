/**
 * `@dream_engine/testing` — the BashirWeb test framework.
 *
 * Playwright-compatible API: `test()` with describe/hooks/modifiers, `expect()`
 * with generic and auto-retrying web matchers, fixtures, project configuration
 * and CLI-ready reporters.
 *
 * @example
 * ```ts
 * import { test, expect } from '@dream_engine/testing';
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

// UI Mode — interactive test runner with watch mode.
export { UiModeRunner, createUiMode } from './ui-mode.js';
export type { UiModeOptions, UiModeEvents, UiTestEntry } from './ui-mode.js';

// Component Testing — mount and test UI components in isolation.
export { ComponentTestHarness, ComponentTestContext, createComponentTesting } from './component-testing.js';
export type { ComponentTestingOptions, MountFn } from './component-testing.js';

// Test Agents — AI-driven test planning, generation, and healing.
export { PlannerAgent, GeneratorAgent, HealerAgent, TestAgentsSystem, createTestAgents } from './test-agents.js';
export type { TestAgentsOptions, TestScenario, GeneratedTest, HealResult, ReasoningModel } from './test-agents.js';
export type { TestStep as AgentTestStep } from './test-agents.js';

export { resolveTestConfig, resolveFromBase, TEST_DEFAULTS } from './config.js';
export type { ResolveTestConfigOptions } from './config.js';

export { discoverFiles, projectForFile, resolveProjects, projectRoot, fileToUrl } from './discovery.js';
export type { DiscoveredFile } from './discovery.js';

export { createReporters, ListReporter, DotReporter, JsonReporter, HtmlReporter, JUnitReporter, TerminalReporter } from './reporters/index.js';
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

// Test flake detection — identify flaky tests via repeated runs and statistics.
export { detectFlake, detectFlakes, type FlakeReport, type FlakeOptions, type FlakeRun } from './flake-detection.js';

// Test impact analysis — determine which tests are affected by code changes.
export { analyzeTestImpact, getAffectedTests, type TestImpactResult, type TestImpactOptions } from './test-impact.js';

// Contract testing — validate API responses against schemas and detect breaking changes.
export { validateResponse, compareSchemas, type SchemaField, type SchemaType, type ContractTestResult, type BreakingChange } from './contract-testing.js';

// Load & stress testing — concurrent user simulation and performance measurement.
export { runLoadTest, quickLoadTest, type LoadTestOptions, type LoadTestResult } from './load-testing.js';

// Mutation testing — measure test suite effectiveness by introducing code mutations.
export { runMutationTest, MUTATION_OPERATORS, type MutationOperator, type MutationResult, type MutationTestReport } from './mutation-testing.js';

// Multi-browser matrix testing — run tests across browsers and compare results.
export { runMatrixTest, type MatrixTestResult, type MatrixReport, type MatrixTestOptions } from './matrix-testing.js';

// AI-powered test generation — generate test suites from natural language requirements.
export { generateTestSuite, generateTestCases, generateCode, type GeneratedTestCase, type GeneratedTestStep, type GeneratedTestSuite, type TestGenerationOptions } from './test-generation.js';
