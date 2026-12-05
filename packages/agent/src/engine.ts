import { createId, RuntimeError, ValidationError, serializeError, type SerializedError } from '@dream_engine/core';
import { JsonDocumentStore } from '@dream_engine/storage';
import type { LocalModelClient } from './local-model.js';
import type { ToolRegistry, AgentResult } from './tools.js';

/**
 * Shared task lifecycle status for the central orchestrator and both agents.
 * Full lifecycle: created → planning → running → (waiting_for_agent | waiting_for_user |
 * paused | recovering | verifying) → completed | failed | cancelled.
 */
export type TaskStatus =
  | 'created'
  | 'planning'
  | 'running'
  | 'waiting_for_agent'
  | 'waiting_for_user'
  | 'paused'
  | 'recovering'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** A single step in a task plan: one tool call. */
export interface TaskStep {
  /** Stable id for the step. */
  id: string;
  /** Tool name to call. */
  tool: string;
  /** Tool arguments (validated against the tool's input schema at execution time). */
  args: Record<string, unknown>;
  /** Human-readable description of what this step does. */
  description?: string;
  /** Step status. */
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  /** Structured result when completed/failed. */
  result?: AgentResult;
  /** Audit timestamps. */
  startedAt?: string;
  finishedAt?: string;
}

/** A persisted agent task with its plan, state and audit log. */
export interface AgentTask {
  id: string;
  /** Owner (token identity) for isolation in hosted mode. */
  owner: string | null;
  /** The original goal or instruction. */
  goal: string;
  status: TaskStatus;
  /** The plan: ordered steps to execute. */
  steps: TaskStep[];
  /** Index of the next step to run (resume point). */
  cursor: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Error that ended the task (failed/cancelled). */
  error: SerializedError | null;
  /** Final summary or output. */
  summary: string | null;
}

/** A single audit-log entry recorded for each step. */
export interface AuditEntry {
  taskId: string;
  stepId: string;
  tool: string;
  status: TaskStep['status'];
  ok: boolean;
  durationMs: number;
  error: SerializedError | null;
  at: string;
}

/** Options for creating a task. */
export interface CreateTaskOptions {
  owner?: string | null;
  /** Explicit plan (skips the planner). When omitted and a model is configured, the planner is used. */
  steps?: Array<{ tool: string; args: Record<string, unknown>; description?: string }>;
  /** Model client used for planning. When omitted, an explicit plan is required. */
  model?: LocalModelClient | null;
}

/** Options for running/resuming a task. */
export interface AgentRunOptions {
  owner?: string | null;
  signal?: AbortSignal;
  /** Optional callback invoked after each step (for live progress). */
  onStep?: (step: TaskStep, task: AgentTask) => void | Promise<void>;
}

/**
 * Persists agent tasks to disk so they survive restarts (R9-style persistence for the agent engine).
 * Tasks are stored as individual JSON documents, validated and resolved safely.
 */
export class TaskStore {
  private readonly store: JsonDocumentStore<AgentTask>;

  constructor(dir: string) {
    this.store = new JsonDocumentStore<AgentTask>(dir, { sensitive: true });
  }

  save(task: AgentTask): void {
    this.store.save(task.id, task);
  }

  get(id: string): AgentTask | null {
    return this.store.get(id) ?? null;
  }

  list(owner?: string | null): AgentTask[] {
    return this.store
      .list()
      .map((id) => this.store.get(id))
      .filter((t): t is AgentTask => Boolean(t) && (owner === undefined || t!.owner === owner))
      .map((t) => ({ ...t }));
  }

  delete(id: string): void {
    this.store.delete(id);
  }

  /** Loads all persisted tasks into memory (call at startup). */
  load(): AgentTask[] {
    return this.list();
  }
}

/**
 * The agent engine (Phase 10): plans goals into tool-call sequences, executes them
 * step by step with persisted state, supports resume after interruption, and records
 * an audit log for every step.
 *
 * The planner uses a {@link LocalModelClient} when one is configured; otherwise a
 * caller must supply an explicit plan. Execution always goes through the
 * {@link ToolRegistry}, so every step is validated and returns a structured result.
 */
export class AgentEngine {
  private readonly tasks = new Map<string, AgentTask>();
  private readonly audit: AuditEntry[] = [];

  constructor(
    private readonly tools: ToolRegistry,
    private readonly store: TaskStore,
  ) {
    for (const task of store.load()) this.tasks.set(task.id, task);
  }

  /** Number of tasks currently tracked (in memory). */
  get taskCount(): number {
    return this.tasks.size;
  }

  /** All audit entries recorded so far (capped at 1000). */
  get auditLog(): readonly AuditEntry[] {
    return this.audit;
  }

  /** Creates a task: plans the goal (or uses an explicit plan) and persists it. */
  async create(goal: string, options: CreateTaskOptions = {}): Promise<AgentTask> {
    if (!goal?.trim()) throw new ValidationError('Task goal is required');
    let steps: TaskStep[];
    if (options.steps?.length) {
      steps = options.steps.map((s) => ({
        id: createId('step'),
        tool: s.tool,
        args: s.args,
        description: s.description,
        status: 'pending' as const,
      }));
    } else if (options.model) {
      steps = await this.plan(goal, options.model);
    } else {
      throw new ValidationError('No plan provided and no model configured; pass steps or a model to plan with');
    }
    const task: AgentTask = {
      id: createId('task'),
      owner: options.owner ?? null,
      goal: goal.trim(),
      status: 'created',
      steps,
      cursor: 0,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      error: null,
      summary: null,
    };
    this.tasks.set(task.id, task);
    this.store.save(task);
    return { ...task };
  }

  /** Plans a goal into tool-call steps using the model. Returns validated steps. */
  private async plan(goal: string, model: LocalModelClient): Promise<TaskStep[]> {
    const toolNames = this.tools.list().map((t) => t.name);
    const system = [
      'You are a planning engine. Given a goal, produce a JSON array of tool calls that accomplish it.',
      `Available tools: ${toolNames.join(', ')}.`,
      'Respond with ONLY a JSON array: [{"tool":"...","args":{...},"description":"..."}].',
      'Do not invent tools. Keep the plan minimal and ordered.',
    ].join('\n');
    const result = await model.complete(system, { temperature: 0 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text);
    } catch {
      throw new RuntimeError('Planner returned non-JSON output');
    }
    if (!Array.isArray(parsed)) throw new RuntimeError('Planner output is not a JSON array');
    return parsed.map((item) => {
      const obj = item as { tool?: unknown; args?: unknown; description?: unknown };
      if (typeof obj.tool !== 'string') throw new RuntimeError('Plan step is missing a tool name');
      if (!toolNames.includes(obj.tool)) throw new RuntimeError(`Plan step references unknown tool: ${obj.tool}`);
      return {
        id: createId('step'),
        tool: obj.tool,
        args: (obj.args as Record<string, unknown>) ?? {},
        description: typeof obj.description === 'string' ? obj.description : undefined,
        status: 'pending' as const,
      };
    });
  }

  /** Runs a task from its current cursor. Resumes if already running. */
  async run(taskId: string, options: AgentRunOptions = {}): Promise<AgentTask> {
    const task = this.requireTask(taskId, options.owner);
    if (task.status === 'running') throw new RuntimeError(`Task ${taskId} is already running`);
    if (task.status === 'completed') return { ...task };
    task.status = 'running';
    task.startedAt ??= new Date().toISOString();
    this.store.save(task);
    try {
      while (task.cursor < task.steps.length) {
        if (options.signal?.aborted) {
          task.status = 'cancelled';
          task.error = serializeError(new RuntimeError('Task cancelled'));
          break;
        }
        const step = task.steps[task.cursor]!;
        step.status = 'running';
        step.startedAt = new Date().toISOString();
        this.store.save(task);
        const started = Date.now();
        const result = await this.tools.call(step.tool, step.args, { signal: options.signal, owner: task.owner ?? undefined });
        step.finishedAt = new Date().toISOString();
        step.result = result;
        step.status = result.ok ? 'completed' : 'failed';
        this.recordAudit(task.id, step, Date.now() - started, result);
        if (!result.ok) {
          task.status = 'failed';
          task.error = result.error;
          task.finishedAt = new Date().toISOString();
          break;
        }
        task.cursor++;
        this.store.save(task);
        await options.onStep?.(step, { ...task });
      }
      if (task.status === 'running') {
        task.status = 'completed';
        task.summary = `Completed ${task.cursor} step(s).`;
        task.finishedAt = new Date().toISOString();
      }
    } catch (error) {
      task.status = 'failed';
      task.error = serializeError(error);
      task.finishedAt = new Date().toISOString();
    }
    this.store.save(task);
    return { ...task };
  }

  /** Resumes an interrupted task (cancelled/failed) from its current cursor. */
  async resume(taskId: string, options: AgentRunOptions = {}): Promise<AgentTask> {
    const task = this.requireTask(taskId, options.owner);
    if (task.status === 'running') throw new RuntimeError(`Task ${taskId} is already running`);
    if (task.status === 'completed') return { ...task };
    // Reset any unfinished step so it can run again.
    const current = task.steps[task.cursor];
    if (current && (current.status === 'running' || current.status === 'failed')) {
      current.status = 'pending';
      current.result = undefined;
      current.startedAt = undefined;
      current.finishedAt = undefined;
    }
    return this.run(taskId, options);
  }

  /** Cancels a running task at the next step boundary. */
  cancel(taskId: string, owner?: string | null): AgentTask {
    const task = this.requireTask(taskId, owner);
    if (task.status === 'completed' || task.status === 'cancelled') return { ...task };
    task.status = 'cancelled';
    task.error = serializeError(new RuntimeError('Task cancelled'));
    task.finishedAt = new Date().toISOString();
    this.store.save(task);
    return { ...task };
  }

  get(taskId: string, owner?: string | null): AgentTask | null {
    const task = this.tasks.get(taskId);
    if (!task || (owner !== undefined && task.owner !== owner)) return null;
    return { ...task };
  }

  list(owner?: string | null): AgentTask[] {
    return [...this.tasks.values()].filter((t) => owner === undefined || t.owner === owner).map((t) => ({ ...t }));
  }

  private requireTask(taskId: string, owner?: string | null): AgentTask {
    const task = this.tasks.get(taskId);
    if (!task || (owner !== undefined && task.owner !== owner)) throw new RuntimeError(`Task ${taskId} not found`);
    return task;
  }

  private recordAudit(taskId: string, step: TaskStep, durationMs: number, result: AgentResult): void {
    this.audit.push({
      taskId,
      stepId: step.id,
      tool: step.tool,
      status: step.status,
      ok: result.ok,
      durationMs,
      error: result.error,
      at: new Date().toISOString(),
    });
    if (this.audit.length > 1000) this.audit.shift();
  }
}
