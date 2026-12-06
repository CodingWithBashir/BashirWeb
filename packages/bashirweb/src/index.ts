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

// Re-export the building blocks so most users only need the `bashirweb` package.
export * from '@dream_engine/core';
export * from '@dream_engine/security';
export * from '@dream_engine/extraction';
export * from '@dream_engine/browser';
export * from '@dream_engine/search';
export * from '@dream_engine/workflow';
export * from '@dream_engine/agent';
export * from '@dream_engine/computer';
export { BashirWebServer, JobQueue, RateLimiter, type ServerBackend, type JobRecord, type JobStatus } from '@dream_engine/server';
export { openDatabase, JsonDocumentStore, KeyValueStore, ensureDataDir, type DataDirLayout } from '@dream_engine/storage';
