import { ConfigurationError, RuntimeError, ValidationError } from '@dream_engine/core';
import {
  type ToolRegistry,
  CollaborationOrchestrator,
  type ReasoningModel,
  type ReasoningInput,
  type ModelDecision,
  type Observation,
  type ProgressCallback,
  type StepRecord,
  type AgentTask,
  type TaskStore,
} from '@dream_engine/agent';
import type { BashirBrowser, BashirPage, BashirContext } from '@dream_engine/browser';
import { createBrowserTools, type BrowserToolContext } from './browser-tools.js';
import { BrowserConsole } from './browser-console.js';

export interface BrowserOperatorOptions {
  /** Maximum number of tabs per session. Default 20. */
  maxTabs?: number;
  /** Maximum number of concurrent sessions. Default 5. */
  maxSessions?: number;
  /** Maximum reasoning steps. Default 25. */
  maxSteps?: number;
  /** Per-step timeout in ms. */
  stepTimeoutMs?: number;
  /** Persist tasks to a TaskStore. */
  store?: TaskStore;
  /** Optional approval handler for consequential actions (clicks on destructive elements, etc.). */
  approvalHandler?: (action: string, details: Record<string, unknown>) => Promise<boolean>;
}

/**
 * A single browser session: a named group of tabs sharing an isolated browser context.
 * Each session creates its own {@link BashirContext} so cookies, storage, and
 * sessions are isolated between sessions.
 */
export class BrowserSession {
  readonly id: string;
  readonly pages = new Map<string, BashirPage>();
  readonly context: BashirContext;

  constructor(
    public readonly browser: BashirBrowser,
    id: string,
    context: BashirContext,
  ) {
    this.id = id;
    this.context = context;
  }

  /** Opens a new tab and registers it within this session's context. */
  async newTab(url?: string): Promise<BashirPage> {
    const page = await this.browser.newPage({ context: this.context });
    this.pages.set(page.id, page);
    if (url) await page.goto(url).catch(() => undefined);
    return page;
  }

  /** Gets a registered page by id. */
  getPage(pageId: string): BashirPage {
    const page = this.pages.get(pageId);
    if (!page) throw new RuntimeError(`Tab ${pageId} not found in session ${this.id}`);
    return page;
  }

  /** Lists all open tabs. */
  listTabs(): Array<{ id: string; url: string; title: string }> {
    return [...this.pages.values()]
      .filter((p) => !p.isClosed)
      .map((p) => ({ id: p.id, url: p.url(), title: '' }));
  }

  /** Closes a tab. */
  async closeTab(pageId: string): Promise<void> {
    const page = this.pages.get(pageId);
    if (page) {
      await page.close().catch(() => undefined);
      this.pages.delete(pageId);
    }
  }

  /** Closes all tabs and the session's isolated context. */
  async destroy(): Promise<void> {
    for (const page of [...this.pages.values()]) {
      await page.close().catch(() => undefined);
    }
    this.pages.clear();
    await this.context.close().catch(() => undefined);
  }
}

/**
 * Manages browser sessions for the Agent 1 operator. Each session owns a set of
 * tabs. The session manager enforces tab/session limits and cleans up on destroy.
 */
export class BrowserSessionManager {
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly maxTabs: number;
  private readonly maxSessions: number;

  constructor(
    private readonly browser: BashirBrowser,
    options: { maxSessions?: number; tabs?: { maxTabs?: number } } = {},
  ) {
    this.maxTabs = options.tabs?.maxTabs ?? 20;
    this.maxSessions = options.maxSessions ?? 5;
  }

  /** Creates a new session with one blank tab and an isolated browser context. */
  async newSession(url?: string): Promise<BrowserSession> {
    if (this.sessions.size >= this.maxSessions) {
      throw new RuntimeError(`Maximum sessions (${this.maxSessions}) reached`);
    }
    const id = `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    // Each session gets its own isolated browser context for cookie/storage isolation.
    const context = await this.browser.newContext();
    const session = new BrowserSession(this.browser, id, context);
    this.sessions.set(session.id, session);
    await session.newTab(url);
    return session;
  }

  /** Creates a new tab in the first session (or a new session if none). */
  async newTab(url?: string): Promise<BashirPage> {
    let session = [...this.sessions.values()][0];
    if (!session) {
      session = await this.newSession(url);
      return session.getPage([...session.pages.keys()][0]!);
    }
    if (session.pages.size >= this.maxTabs) {
      throw new RuntimeError(`Maximum tabs (${this.maxTabs}) reached in session ${session.id}`);
    }
    return session.newTab(url);
  }

  /** Gets a page from any session by its id. */
  getPage(pageId: string): BashirPage {
    for (const session of this.sessions.values()) {
      if (session.pages.has(pageId)) return session.getPage(pageId);
    }
    throw new RuntimeError(`Tab ${pageId} not found in any session`);
  }

  /** Lists all tabs across all sessions. */
  listTabs(): Array<{ id: string; url: string; title: string; sessionId: string }> {
    const tabs: Array<{ id: string; url: string; title: string; sessionId: string }> = [];
    for (const session of this.sessions.values()) {
      for (const page of session.pages.values()) {
        if (!page.isClosed) tabs.push({ id: page.id, url: page.url(), title: '', sessionId: session.id });
      }
    }
    return tabs;
  }

  /** Closes a tab by id. */
  async closeTab(pageId: string): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.pages.has(pageId)) {
        await session.closeTab(pageId);
        return;
      }
    }
    throw new RuntimeError(`Tab ${pageId} not found`);
  }

  /** Destroys all sessions. */
  async destroyAll(): Promise<void> {
    for (const session of [...this.sessions.values()]) {
      await session.destroy();
    }
    this.sessions.clear();
  }
}

/**
 * **Agent 1 — the AI browser operator.**
 *
 * An autonomous agent that drives a real browser through a continuous
 * observe → reason → act → observe loop across **multiple tabs**. A
 * {@link ReasoningModel} decides which browser tool to call; the
 * {@link CollaborationOrchestrator} executes it through the tool registry, captures
 * the observation, and feeds it back.
 *
 * **Provider-agnostic — no AI is hardcoded.** Any {@link ReasoningModel} implementation
 * can drive the operator. Constructing without a model is allowed (the tool layer works
 * standalone); calling {@link run} without a model throws a {@link ConfigurationError}.
 */
export class BrowserOperator {
  readonly sessions: BrowserSessionManager;
  private readonly tools: ReturnType<typeof createBrowserTools>;
  private readonly orchestrator: CollaborationOrchestrator;
  private readonly model?: ReasoningModel;
  private readonly tasks = new Map<string, AgentTask>();
  private readonly stepHandlers = new Map<string, ProgressCallback>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly maxTabs: number;
  private readonly maxSessions: number;
  private readonly maxSteps: number;
  readonly console: BrowserConsole;
  private readonly approvalHandler?: (action: string, details: Record<string, unknown>) => Promise<boolean>;

  constructor(
    private readonly browser: BashirBrowser,
    model?: ReasoningModel,
    options: BrowserOperatorOptions = {},
  ) {
    this.maxTabs = options.maxTabs ?? 20;
    this.maxSessions = options.maxSessions ?? 5;
    this.maxSteps = options.maxSteps ?? 25;
    this.model = model;

    this.sessions = new BrowserSessionManager(browser, { maxSessions: this.maxSessions, tabs: { maxTabs: this.maxTabs } });
    this.approvalHandler = options.approvalHandler;
    this.console = new BrowserConsole();

    this.tools = createBrowserTools({ approvalHandler: this.approvalHandler });

    const lazyModel: ReasoningModel = {
      nextAction: (input) => this.requireModel().nextAction(input),
    };
    this.orchestrator = new CollaborationOrchestrator(this.tools, lazyModel, {
      maxSteps: this.maxSteps,
      stepTimeoutMs: options.stepTimeoutMs,
      store: options.store,
    });
  }

  private requireModel(): ReasoningModel {
    if (!this.model) throw new ConfigurationError('BrowserOperator requires a ReasoningModel to run tasks. No default model is hardcoded.');
    return this.model;
  }

  /** Returns the operator's tool registry. */
  toolRegistry(): ToolRegistry {
    return this.tools;
  }

  /** The list of tool names available to the agent. */
  toolNames(): string[] {
    return this.tools.list().map((t) => t.name);
  }

  /** Runs a goal through the browser reasoning loop. */
  async run(goal: string, options: { signal?: AbortSignal; onStep?: ProgressCallback; id?: string } = {}): Promise<AgentTask> {
    const id = options.id ?? `browser-${goal.slice(0, 24).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'goal'}-${Date.now().toString(36)}`;
    this.console.taskEvent({ id, status: 'running', goal, steps: [], cursor: 0, createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), finishedAt: null, error: null, summary: null, owner: null }, 'started');
    if (options.onStep) this.stepHandlers.set(id, options.onStep);
    const wrappedOnStep: ProgressCallback = (step, task) => {
      this.console.record(step.index, step.tool, step.status, step.reasoning, step.summary);
      const handler = this.stepHandlers.get(id);
      return handler?.(step, task);
    };
    try {
      const task = await this.orchestrator.run(goal, {
        signal: options.signal,
        onStep: wrappedOnStep,
        id,
      });
      this.tasks.set(id, task);
      this.console.taskEvent(task, task.summary ?? 'finished');
      return task;
    } finally {
      this.stepHandlers.delete(id);
    }
  }

  /** Resumes a paused task. */
  async resume(taskId: string, options: { signal?: AbortSignal; onStep?: ProgressCallback } = {}): Promise<AgentTask> {
    if (options.onStep) this.stepHandlers.set(taskId, options.onStep);
    try {
      return await this.orchestrator.resume(taskId, {
        signal: options.signal,
        onStep: (step, task) => {
          this.console.record(step.index, step.tool, step.status, step.reasoning, step.summary);
          return this.stepHandlers.get(taskId)?.(step, task);
        },
      });
    } finally {
      this.stepHandlers.delete(taskId);
    }
  }

  /** Returns a task by id. */
  task(taskId: string): AgentTask | null {
    return this.orchestrator.task(taskId);
  }

  /** Returns step records for a task. */
  steps(taskId: string): StepRecord[] {
    return this.orchestrator.stepsFor(taskId);
  }

  /** Stops a running task. */
  stop(taskId: string): void {
    this.orchestrator.stop(taskId);
  }

  /** Stops all running tasks. */
  stopAll(): void {
    this.orchestrator.stopAll();
    void this.sessions.destroyAll();
  }

  /** Destroys all browser sessions. */
  async destroy(): Promise<void> {
    this.stopAll();
    await this.sessions.destroyAll();
  }
}

/** Helper to build a BrowserOperator with a model. */
export function createBrowserOperator(
  browser: BashirBrowser,
  model: ReasoningModel,
  options: BrowserOperatorOptions = {},
): BrowserOperator {
  return new BrowserOperator(browser, model, options);
}

export { ConfigurationError, RuntimeError, ValidationError, type ReasoningModel, type ReasoningInput, type ModelDecision, type Observation, type ProgressCallback, type AgentTask };
export type { BrowserToolContext };
