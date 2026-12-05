import { ConfigurationError, RuntimeError, ValidationError, serializeError } from '@dream_engine/core';
import { TaskStore, type AgentTask, type TaskStep } from './engine.js';
import type { ToolRegistry, AgentResult } from './tools.js';
import {
  type ReasoningModel,
  type ReasoningInput,
  type ModelDecision,
  type Observation,
  type ProviderKind,
} from './providers.js';

export type { ReasoningModel, ReasoningInput, ModelDecision, Observation } from './providers.js';

export interface OrchestratorOptions {
  /** Maximum number of actions before the task is failed. */
  maxSteps: number;
  /** Per-step timeout in ms. */
  stepTimeoutMs?: number;
  /** Persist tasks to a TaskStore (enables resume after restart). */
  store?: TaskStore;
}

/** Progress callback invoked after each executed step. */
export type ProgressCallback = (step: StepRecord, task: AgentTask) => void | Promise<void>;

/** A record of one executed action within a task. */
export interface StepRecord {
  index: number;
  tool: string;
  args: Record<string, unknown>;
  status: 'ok' | 'failed' | 'skipped';
  reasoning: string;
  summary: string;
  observation: Observation;
  result?: AgentResult;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

/**
 * The shared adaptive orchestrator. Drives Agent 1 (and Agent 2) through a continuous
 * **observe → reason → act → observe** loop:
 *
 * 1. Build a {@link ReasoningInput} from the goal, available tools and observation history.
 * 2. Ask the {@link ReasoningModel} for the next decision (tool / done / needsHelp).
 * 3. Execute the tool through the {@link ToolRegistry} (validated, permission-checked).
 * 4. Capture a fresh observation of the result and feed it back.
 * 5. Repeat until done, needsHelp (pause), the step budget, or cancellation.
 *
 * A failed tool call does NOT end the task — the observation is recorded and the loop
 * continues so the model can adapt. `needsHelp` pauses the task and saves a checkpoint
 * so it can be resumed after human intervention.
 */
export class CollaborationOrchestrator {
  private readonly tasks = new Map<string, AgentTask>();
  private readonly steps = new Map<string, StepRecord[]>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(
    private readonly tools: ToolRegistry,
    private readonly model: ReasoningModel,
    private readonly options: OrchestratorOptions,
  ) {
    if (!model) throw new ConfigurationError('CollaborationOrchestrator requires a ReasoningModel. No default model is hardcoded.');
    if (options.store) {
      for (const task of options.store.load()) {
        this.tasks.set(task.id, task);
        this.steps.set(task.id, []);
      }
    }
  }

  /** The list of tool names available to the agent. */
  get toolNames(): string[] {
    return this.tools.list().map((t) => t.name);
  }

  /** Runs a goal through the reasoning loop. Returns the final task. */
  async run(goal: string, options: { signal?: AbortSignal; onStep?: ProgressCallback; id?: string } = {}): Promise<AgentTask> {
    if (!goal?.trim()) throw new ValidationError('Goal is required');
    const id = options.id ?? `agent-${goal.slice(0, 24).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'goal'}-${Date.now().toString(36)}`;
    const task: AgentTask = {
      id,
      owner: null,
      goal: goal.trim(),
      status: 'running',
      steps: [],
      cursor: 0,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      summary: null,
    };
    this.tasks.set(id, task);
    this.steps.set(id, []);
    this.options.store?.save(task);

    const controller = new AbortController();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    this.controllers.set(id, controller);

    const history: Observation[] = [];
    const stepRecords: StepRecord[] = [];
    try {
      for (let i = 0; i < this.options.maxSteps; i++) {
        if (controller.signal.aborted) {
          task.status = 'cancelled';
          task.error = serializeError(new RuntimeError('Task cancelled'));
          break;
        }
        const input: ReasoningInput = {
          goal: task.goal,
          tools: this.tools.list().map((t) => ({ name: t.name, description: t.description })),
          history,
          stepsTaken: i,
          maxSteps: this.options.maxSteps,
        };
        let decision: ModelDecision;
        try {
          decision = await this.withTimeout(this.model.nextAction(input), this.options.stepTimeoutMs ?? 30_000, id);
        } catch (error) {
          if (error instanceof ConfigurationError) throw error;
          // Model call failed — record and try to continue; if it's a hard error, fail.
          history.push({ tool: 'reason', ok: false, summary: `Model error: ${(error as Error).message}`, at: new Date().toISOString() });
          continue;
        }

        if (decision.action === 'done') {
          task.status = 'completed';
          task.summary = decision.summary;
          task.finishedAt = new Date().toISOString();
          this.options.store?.save(task);
          return { ...task };
        }
        if (decision.action === 'needsHelp') {
          task.status = 'paused';
          task.summary = decision.reason;
          task.finishedAt = new Date().toISOString();
          this.options.store?.save(task);
          return { ...task };
        }

        // Execute the tool.
        const startedAt = new Date().toISOString();
        const started = Date.now();
        const result = await this.tools.call(decision.tool, decision.args, { signal: controller.signal });
        const finishedAt = new Date().toISOString();
        const observation: Observation = {
          tool: decision.tool,
          ok: result.ok,
          summary: result.ok ? summarizeResult(result) : `Failed: ${result.error?.message ?? 'unknown error'}`,
          result,
          at: finishedAt,
        };
        history.push(observation);

        const record: StepRecord = {
          index: i,
          tool: decision.tool,
          args: decision.args,
          status: result.ok ? 'ok' : 'failed',
          reasoning: decision.reasoning,
          summary: observation.summary,
          observation,
          result,
          startedAt,
          finishedAt,
          durationMs: Date.now() - started,
        };
        stepRecords.push(record);
        task.steps.push({
          id: `step-${i}`,
          tool: decision.tool,
          args: decision.args,
          description: decision.reasoning,
          status: result.ok ? 'completed' : 'failed',
          result,
          startedAt,
          finishedAt,
        });
        this.steps.set(id, stepRecords);
        this.options.store?.save(task);
        await options.onStep?.(record, { ...task });

        // A failed action does not end the loop — the model sees the failure and adapts.
      }
      // Step budget exhausted.
      task.status = 'failed';
      task.error = serializeError(new RuntimeError(`Task exceeded maximum steps (${this.options.maxSteps})`));
      task.finishedAt = new Date().toISOString();
      this.options.store?.save(task);
      return { ...task };
    } catch (error) {
      if (error instanceof ConfigurationError) throw error;
      task.status = 'failed';
      task.error = serializeError(error);
      task.finishedAt = new Date().toISOString();
      this.options.store?.save(task);
      return { ...task };
    } finally {
      this.controllers.delete(id);
    }
  }

  /** Resumes a paused task. Returns the final task. */
  async resume(taskId: string, options: { signal?: AbortSignal; onStep?: ProgressCallback } = {}): Promise<AgentTask> {
    const task = this.tasks.get(taskId);
    if (!task) throw new RuntimeError(`Task ${taskId} not found`);
    if (task.status === 'completed' || task.status === 'cancelled') return { ...task };
    if (task.status !== 'paused') {
      task.status = 'running';
      task.startedAt ??= new Date().toISOString();
    }
    this.options.store?.save(task);

    const controller = new AbortController();
    if (options.signal) options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    this.controllers.set(taskId, controller);

    const history: Observation[] = this.steps.get(taskId)?.map((s) => s.observation) ?? [];
    try {
      for (let i = task.steps.length; i < this.options.maxSteps; i++) {
        if (controller.signal.aborted) {
          task.status = 'cancelled';
          task.error = serializeError(new RuntimeError('Task cancelled'));
          break;
        }
        const input: ReasoningInput = {
          goal: task.goal,
          tools: this.tools.list().map((t) => ({ name: t.name, description: t.description })),
          history,
          stepsTaken: i,
          maxSteps: this.options.maxSteps,
        };
        const decision = await this.withTimeout(this.model.nextAction(input), this.options.stepTimeoutMs ?? 30_000, taskId);
        if (decision.action === 'done') {
          task.status = 'completed';
          task.summary = decision.summary;
          task.finishedAt = new Date().toISOString();
          this.options.store?.save(task);
          return { ...task };
        }
        if (decision.action === 'needsHelp') {
          task.status = 'paused';
          task.summary = decision.reason;
          task.finishedAt = new Date().toISOString();
          this.options.store?.save(task);
          return { ...task };
        }
        const startedAt = new Date().toISOString();
        const started = Date.now();
        const result = await this.tools.call(decision.tool, decision.args, { signal: controller.signal });
        const finishedAt = new Date().toISOString();
        const observation: Observation = {
          tool: decision.tool,
          ok: result.ok,
          summary: result.ok ? summarizeResult(result) : `Failed: ${result.error?.message ?? 'unknown error'}`,
          result,
          at: finishedAt,
        };
        history.push(observation);
        const record: StepRecord = {
          index: i,
          tool: decision.tool,
          args: decision.args,
          status: result.ok ? 'ok' : 'failed',
          reasoning: decision.reasoning,
          summary: observation.summary,
          observation,
          result,
          startedAt,
          finishedAt,
          durationMs: Date.now() - started,
        };
        task.steps.push({
          id: `step-${i}`,
          tool: decision.tool,
          args: decision.args,
          description: decision.reasoning,
          status: result.ok ? 'completed' : 'failed',
          result,
          startedAt,
          finishedAt,
        });
        this.options.store?.save(task);
        await options.onStep?.(record, { ...task });
      }
      task.status = 'failed';
      task.error = serializeError(new RuntimeError(`Task exceeded maximum steps (${this.options.maxSteps})`));
      task.finishedAt = new Date().toISOString();
      this.options.store?.save(task);
      return { ...task };
    } catch (error) {
      if (error instanceof ConfigurationError) throw error;
      task.status = 'failed';
      task.error = serializeError(error);
      task.finishedAt = new Date().toISOString();
      this.options.store?.save(task);
      return { ...task };
    } finally {
      this.controllers.delete(taskId);
    }
  }

  /** Stops a running task. */
  stop(taskId: string): void {
    this.controllers.get(taskId)?.abort();
    const task = this.tasks.get(taskId);
    if (task && task.status === 'running') {
      task.status = 'cancelled';
      task.error = serializeError(new RuntimeError('Task cancelled'));
      task.finishedAt = new Date().toISOString();
      this.options.store?.save(task);
    }
  }

  /** Stops all running tasks. */
  stopAll(): void {
    for (const id of [...this.controllers.keys()]) this.stop(id);
  }

  /** Returns a task by id. */
  task(taskId: string): AgentTask | null {
    return this.tasks.get(taskId) ? { ...this.tasks.get(taskId)! } : null;
  }

  /** Returns the step records for a task. */
  stepsFor(taskId: string): StepRecord[] {
    return this.steps.get(taskId) ? [...this.steps.get(taskId)!] : [];
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number, taskId: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new RuntimeError(`Step timed out after ${ms}ms`, { details: { taskId } })), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function summarizeResult(result: AgentResult): string {
  const data = result.data;
  if (data == null) return `${result.tool} succeeded`;
  if (typeof data === 'string') return `${result.tool}: ${data.slice(0, 200)}`;
  if (typeof data === 'object') {
    try {
      return `${result.tool}: ${JSON.stringify(data).slice(0, 200)}`;
    } catch {
      return `${result.tool} succeeded`;
    }
  }
  return `${result.tool} succeeded`;
}

export type { ProviderKind };
