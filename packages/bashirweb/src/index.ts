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

// Re-export the building blocks so most users only need the `bashirweb` package.
export * from '@bashirweb/core';
export * from '@bashirweb/security';
export * from '@bashirweb/extraction';
export * from '@bashirweb/browser';
export * from '@bashirweb/search';
export * from '@bashirweb/workflow';
export * from '@bashirweb/agent';
export * from '@bashirweb/computer';
export { BashirWebServer, JobQueue, RateLimiter, type ServerBackend, type JobRecord, type JobStatus } from '@bashirweb/server';
export { openDatabase, JsonDocumentStore, KeyValueStore, ensureDataDir, type DataDirLayout } from '@bashirweb/storage';
