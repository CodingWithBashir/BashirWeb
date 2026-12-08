export { BashirWeb, createBashirWeb, type BashirWebOptions, type HealthReport } from './bashirweb.js';
export { LocalRuntime, type LocalRuntimeOptions } from './local.js';
export { RemoteClient, RemotePage, RemoteSession, deserializeError, type WebPage, type WebSmart, type WebVisual } from './remote.js';
export { BrowserWorkflowHost } from './workflow-host.js';
export { createAgentTools } from './tools.js';
export { LocalServerBackend } from './backend.js';
export { PAGE_ACTIONS, PAGE_ACTION_NAMES, runPageAction } from './page-actions.js';
export { startServer, type StartServerOptions } from './serve.js';

// Browser operator (Agent 1) — multi-tab browser automation.
export { BrowserOperator, BrowserSession, BrowserSessionManager, createBrowserOperator, type BrowserOperatorOptions } from './browser-operator.js';
export { createBrowserTools, type BrowserToolContext } from './browser-tools.js';
export { BrowserConsole, type ConsoleEntry, type ConsoleSink } from './browser-console.js';

// Agent 1 Terminal — Chrome Extension Bridge (library API).
export { startAgent1Terminal, type Agent1TerminalOptions, type Agent1TaskResult } from './agent1-terminal.js';

// Agent 2 Terminal — Computer Agent Bridge (library API).
// Uses the same Chrome extension + AI chat tab as Agent 1, but executes
// local filesystem and terminal commands instead of browser actions.
export { startAgent2Terminal, type Agent2TerminalOptions, type Agent2TaskResult } from './agent2-terminal.js';

// Feature catalog — 30 features beyond Playwright.
export { FEATURES, listFeatures, featuresByStatus, featureSummary, formatFeatureTable, TOTAL_FEATURES, type FeatureInfo, type FeatureCategory, type FeatureStatus } from './features.js';

// New browser capability modules (re-exported from @dream_engine/browser).
export {
  diffScreenshots,
  saveBaseline,
  loadBaseline,
  visualRegression,
  type VisualDiffOptions,
  type VisualDiffResult,
} from '@dream_engine/browser';

export {
  auditAccessibility,
  quickA11yCheck,
  type A11yReport,
  type A11yIssue,
  type A11ySeverity,
  type A11yRuleId,
} from '@dream_engine/browser';

export {
  collectPerformance,
  profilePerformance,
  type PerformanceReport,
  type PerformanceMetric,
} from '@dream_engine/browser';

export {
  startScreencast,
  screencastUntil,
  type ScreencastHandle,
  type ScreencastOptions,
} from '@dream_engine/browser';

// Webhook & event-driven automation — trigger workflows on external events.
export {
  createWebhookReceiver,
  CronScheduler,
  type WebhookConfig,
  type WebhookReceiver,
  type WebhookTrigger,
} from './webhooks.js';

// CI/CD integration — generate CI/CD configs for GitHub Actions, GitLab, Jenkins, CircleCI.
export {
  generateCiConfig,
  getCiRecommendations,
  type CiPlatform,
  type CiConfigOptions,
} from './ci-cd.js';

// Dashboard live monitoring — real-time test run and session monitoring.
export {
  LiveDashboard,
  createDashboard,
  type DashboardMetric,
  type DashboardSnapshot,
  type DashboardActivity,
  type DashboardOptions,
} from './dashboard.js';

// Natural language automation — convert NL descriptions into workflows.
export {
  parseNaturalLanguage,
  type NlWorkflow,
  type NlWorkflowStep,
  type NlAutomationOptions,
} from './nl-automation.js';

// Plugin system — extensible runtime plugin loading and management.
export {
  createPluginRegistry,
  type PluginManifest,
  type Plugin,
  type PluginContext,
  type PluginRegistry,
} from './plugin-system.js';

// Re-export the building blocks so most users only need the `bashirweb` package.
export * from '@dream_engine/core';
export * from '@dream_engine/security';
export * from '@dream_engine/extraction';
export * from '@dream_engine/browser';
export * from '@dream_engine/search';
export * from '@dream_engine/workflow';
export * from '@dream_engine/agent';
// Testing — re-exported selectively to avoid name conflicts with other packages
export { test, expect, runTests, detectFlake, detectFlakes, analyzeTestImpact, getAffectedTests, validateResponse, compareSchemas, runLoadTest, quickLoadTest, runMutationTest, MUTATION_OPERATORS, runMatrixTest, generateTestSuite, generateTestCases, generateCode } from '@dream_engine/testing';
export type {
  TestStatus,
  TestStep,
  TestInfo,
  TestResult,
  TestOptions,
  FlakeReport,
  FlakeOptions,
  FlakeRun,
  TestImpactResult,
  TestImpactOptions,
  SchemaField,
  SchemaType,
  ContractTestResult,
  BreakingChange,
  LoadTestOptions,
  LoadTestResult,
  MutationOperator,
  MutationResult,
  MutationTestReport,
  MatrixTestResult,
  MatrixReport,
  MatrixTestOptions,
  GeneratedTestCase,
  GeneratedTestStep,
  GeneratedTestSuite,
  TestGenerationOptions,
} from '@dream_engine/testing';
export * from '@dream_engine/computer';
export { BashirWebServer, JobQueue, RateLimiter, type ServerBackend, type JobRecord, type JobStatus } from '@dream_engine/server';
export { openDatabase, JsonDocumentStore, KeyValueStore, ensureDataDir, type DataDirLayout } from '@dream_engine/storage';
