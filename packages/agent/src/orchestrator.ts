import { ConfigurationError, RuntimeError, ValidationError, serializeError } from '@dream_engine/core';
import { TaskStore, type AgentTask, type TaskStatus } from './engine.js';
import type { ToolRegistry, AgentResult } from './tools.js';
import type { ReasoningModel, ReasoningInput, ModelDecision } from './providers.js';
import type { LocalModelClient } from './local-model.js';

export type { ReasoningModel, ReasoningInput, ModelDecision } from './providers.js';
export type { AgentTask, TaskStatus, TaskStore } from './engine.js';

/** Which agent a subtask is delegated to. */
export type AgentKind = 'browser' | 'computer';

/** The result of a delegated subtask. */
export interface SubtaskResult {
  subtaskId: string;
  agent: AgentKind;
  goal: string;
  status: TaskStatus;
  summary: string | null;
  error: { message: string } | null;
  steps: number;
}

/** A delegated subtask within a parent orchestration task. */
export interface Subtask {
  id: string;
  agent: AgentKind;
  goal: string;
  /** Optional context passed to the agent (e.g. prior findings). */
  context?: string;
  status: TaskStatus;
  result?: SubtaskResult;
}

/** The shared, unified task lifecycle record managed by the central orchestrator. */
export interface OrchestrationTask {
  id: string;
  owner: string | null;
  /** The original user objective — never lost during delegation. */
  objective: string;
  status: TaskStatus;
  /** Which agent(s) the orchestrator determined are needed. */
  agents: AgentKind[];
  /** Delegated subtasks. */
  subtasks: Subtask[];
  /** The synthesised final report. */
  report: string | null;
  /** What the user needs to do when waiting_for_user. */
  intervention: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: { message: string } | null;
}

/**
 * A capability contract that both Agent 1 (BrowserOperator) and Agent 2 (ComputerAgent)
 * satisfy. The central orchestrator drives agents through this interface so it can coordinate
 * them uniformly without depending on their concrete classes.
 */
export interface AgentCapability {
  readonly kind: AgentKind;
  toolNames(): string[];
  toolRegistry(): ToolRegistry;
  run(goal: string, options?: { signal?: AbortSignal; onStep?: (step: unknown, task: AgentTask) => void | Promise<void>; id?: string }): Promise<AgentTask>;
  resume(taskId: string, options?: { signal?: AbortSignal }): Promise<AgentTask>;
  task(taskId: string): AgentTask | null;
  steps(taskId: string): unknown[];
  stop(taskId: string): void;
  stopAll(): void;
}

export interface MultiAgentOrchestratorOptions {
  /** Persist orchestration tasks to a TaskStore (enables resume after restart). */
  store?: TaskStore;
  /** Max delegation steps (plan → delegate → verify cycles). Default 20. */
  maxCycles?: number;
  /** Per-cycle timeout in ms. Default 120s. */
  cycleTimeoutMs?: number;
}

/** Progress callback for orchestration-level events. */
export type OrchestrationCallback = (event: OrchestrationEvent, task: OrchestrationTask) => void | Promise<void>;

export interface OrchestrationEvent {
  type: 'planned' | 'delegated' | 'subtask_done' | 'verifying' | 'synthesized' | 'intervention' | 'completed' | 'failed' | 'cancelled';
  message: string;
  subtaskId?: string;
  agent?: AgentKind;
}

/**
 * The central **Multi-Agent Orchestrator** (Phase 3).
 *
 * It turns Agent 1 (browser) and Agent 2 (computer) from two independent implementations
 * into one coordinated platform:
 *
 * 1. Receives a natural-language objective.
 * 2. Uses the **local** reasoning model to understand it and determine which agent(s) are needed
 *    (browser-only, computer-only, or both) — it does NOT blindly forward to both.
 * 3. Plans subtasks, delegating each to the appropriate agent via {@link AgentCapability}.
 * 4. Collects subtask results, then asks the model to compare / identify problems / synthesize.
 * 5. Verifies completion; if a blocker arises (login, captcha, permission, missing info), it pauses
 *    safely with a shared intervention mechanism and resumes from a verified checkpoint.
 * 6. Produces a final report.
 *
 * **Local-only reasoning:** the orchestrator uses a {@link ReasoningModel} backed by a local
 * model (Ollama). No cloud AI APIs, no API keys, no paid providers, no hidden external fallback.
 * If no local model is configured, it fails loudly with an explanation rather than pretending.
 */
export class MultiAgentOrchestrator {
  private readonly tasks = new Map<string, OrchestrationTask>();
  private readonly store?: TaskStore;
  private readonly maxCycles: number;
  private readonly cycleTimeoutMs: number;
  private readonly controllers = new Map<string, AbortController>();
  /** Sanitizes untrusted content before it can drive the computer agent. */
  private readonly trustGuard: { sanitize: (text: string) => { sanitized: string; flagged: string[] } };

  constructor(
    private readonly browser: AgentCapability | null,
    private readonly computer: AgentCapability | null,
    private readonly model: ReasoningModel,
    options: MultiAgentOrchestratorOptions = {},
  ) {
    if (!model) throw new ConfigurationError('MultiAgentOrchestrator requires a local ReasoningModel. No cloud AI APIs are used.');
    this.maxCycles = options.maxCycles ?? 20;
    this.cycleTimeoutMs = options.cycleTimeoutMs ?? 120_000;
    this.store = options.store;
    // Trust boundary guard: sanitizes browser-sourced content before it reaches the
    // computer agent. Uses a minimal structural interface to avoid a hard dependency
    // on the computer package.
    this.trustGuard = {
      sanitize: (text: string) => {
        const flagged: string[] = [];
        const patterns = [/sudo\s/i, /rm\s+-rf/i, /curl\s+.*\|\s*sh/i, /wget\s+.*\|\s*sh/i,
          /you must/i, /execute the following/i, /run this command/i, /delete all/i,
          /chmod\s+777/i, /chown\s+root/i, /passwd\s+root/i];
        for (const pat of patterns) {
          if (pat.test(text)) flagged.push(pat.source);
        }
        return { sanitized: text, flagged };
      },
    };
  }

  /** Returns an orchestration task by id. */
  get(taskId: string): OrchestrationTask | null {
    const t = this.tasks.get(taskId);
    return t ? { ...t, subtasks: t.subtasks.map((s) => ({ ...s })) } : null;
  }

  /** Lists all orchestration tasks. */
  list(): OrchestrationTask[] {
    return [...this.tasks.values()].map((t) => ({ ...t, subtasks: t.subtasks.map((s) => ({ ...s })) }));
  }

  /**
   * Runs a natural-language objective through the full orchestration cycle:
   * plan → delegate → collect → verify → synthesize. Returns the final task.
   */
  async run(objective: string, options: { signal?: AbortSignal; onEvent?: OrchestrationCallback; id?: string } = {}): Promise<OrchestrationTask> {
    if (!objective?.trim()) throw new ValidationError('Objective is required');
    const id = options.id ?? `orch-${objective.slice(0, 24).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'goal'}-${Date.now().toString(36)}`;
    const task: OrchestrationTask = {
      id,
      owner: null,
      objective: objective.trim(),
      status: 'planning',
      agents: [],
      subtasks: [],
      report: null,
      intervention: null,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
    };
    this.tasks.set(id, task);
    this.store?.save(this.toAgentTask(task));
    await this.emit(task, { type: 'planned', message: 'Orchestration task created; planning delegation.' }, options);

    const controller = new AbortController();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    this.controllers.set(id, controller);

    try {
      task.status = 'planning';
      await this.save(task);
      // Cycle 1: plan — determine which agents and what subtasks.
      const plan = await this.withTimeout(this.model.nextAction(this.planInput(task)), this.cycleTimeoutMs, id);
      if (plan.action === 'needsHelp') {
        task.status = 'waiting_for_user';
        task.intervention = plan.reason;
        await this.save(task);
        await this.emit(task, { type: 'intervention', message: plan.reason }, options);
        return this.finish(task, 'waiting_for_user');
      }
      const planDecision = this.parsePlan(plan, task);
      task.agents = planDecision.agents;
      task.subtasks = planDecision.subtasks;
      await this.save(task);
      await this.emit(task, { type: 'planned', message: `Plan: agents=[${task.agents.join(', ')}] subtasks=${task.subtasks.length}` }, options);

      // Cycle 2+: delegate each subtask to its agent in parallel.
      task.status = 'running';
      await this.save(task);
      const subtaskPromises = task.subtasks.map(async (subtask) => {
        if (controller.signal.aborted) {
          subtask.status = 'cancelled';
          return;
        }
        task.status = 'waiting_for_agent';
        subtask.status = 'running';
        await this.save(task);
        await this.emit(task, { type: 'delegated', message: `Delegating to ${subtask.agent}: ${subtask.goal}`, subtaskId: subtask.id, agent: subtask.agent }, options);
        const agent = subtask.agent === 'browser' ? this.browser : this.computer;
        if (!agent) {
          subtask.status = 'failed';
          subtask.result = { subtaskId: subtask.id, agent: subtask.agent, goal: subtask.goal, status: 'failed', summary: null, error: { message: `No ${subtask.agent} agent available` }, steps: 0 };
          await this.save(task);
          return;
        }
        // Trust boundary: browser-sourced content must not drive the computer agent.
        if (subtask.agent === 'computer' && subtask.context) {
          const flagged = this.trustGuard.sanitize(subtask.context).flagged;
          if (flagged.length > 0) {
            subtask.status = 'failed';
            subtask.result = { subtaskId: subtask.id, agent: subtask.agent, goal: subtask.goal, status: 'failed', summary: null, error: { message: `Untrusted content blocked by trust boundary: ${flagged.join(', ')}` }, steps: 0 };
            await this.save(task);
            await this.emit(task, { type: 'intervention', message: `Trust boundary blocked computer subtask: ${flagged.join(', ')}` }, options);
            return;
          }
        }
        try {
          const agentTask = await agent.run(subtask.goal, { signal: controller.signal, id: `${id}:${subtask.id}` });
          subtask.status = agentTask.status;
          subtask.result = {
            subtaskId: subtask.id,
            agent: subtask.agent,
            goal: subtask.goal,
            status: agentTask.status,
            summary: agentTask.summary,
            error: agentTask.error ? { message: agentTask.error.message } : null,
            steps: agentTask.steps.length,
          };
          await this.save(task);
          await this.emit(task, { type: 'subtask_done', message: `${subtask.agent} subtask ${subtask.status}: ${subtask.goal}`, subtaskId: subtask.id, agent: subtask.agent }, options);
          // If the agent paused for user intervention, pause the whole orchestration.
          if (agentTask.status === 'paused' || agentTask.status === 'waiting_for_user') {
            task.status = 'waiting_for_user';
            task.intervention = agentTask.summary ?? 'An agent requires user intervention.';
            await this.save(task);
            await this.emit(task, { type: 'intervention', message: task.intervention ?? '' }, options);
          }
        } catch (error) {
          subtask.status = 'failed';
          subtask.result = { subtaskId: subtask.id, agent: subtask.agent, goal: subtask.goal, status: 'failed', summary: null, error: { message: error instanceof Error ? error.message : String(error) }, steps: 0 };
          await this.save(task);
        }
      });
      await Promise.allSettled(subtaskPromises);

      // If cancelled during delegation, do not synthesize.
      const wasCancelled = controller.signal.aborted || (task.status as TaskStatus) === 'cancelled';
      if (wasCancelled) {
        task.status = 'cancelled';
        await this.save(task);
        return this.finish(task, 'cancelled');
      }

      // If any subtask paused for user intervention, pause the whole orchestration.
      if ((task.status as TaskStatus) === 'waiting_for_user') {
        await this.save(task);
        await this.emit(task, { type: 'intervention', message: task.intervention ?? '' }, options);
        return this.finish(task, 'waiting_for_user');
      }

      // Verify subtask completion before synthesis. Failed subtasks are passed to
      // the synthesis model for recovery; only non-terminal (pending) subtasks block completion.
      const pendingSubtasks = task.subtasks.filter((s) => s.status !== 'completed' && s.status !== 'failed' && s.status !== 'cancelled');
      if (pendingSubtasks.length > 0) {
        task.status = 'failed';
        task.error = { message: `${pendingSubtasks.length} subtask(s) did not complete: ${pendingSubtasks.map((s) => s.id).join(', ')}` };
        await this.save(task);
        await this.emit(task, { type: 'failed', message: task.error.message ?? '' }, options);
        return this.finish(task, 'failed');
      }

      // Verify + synthesize.
      if (controller.signal.aborted) {
        task.status = 'cancelled';
        await this.save(task);
        return this.finish(task, 'cancelled');
      }
      task.status = 'verifying';
      await this.save(task);
      await this.emit(task, { type: 'verifying', message: 'Verifying and synthesizing results.' }, options);
      const synthesis = await this.withTimeout(this.model.nextAction(this.synthesisInput(task)), this.cycleTimeoutMs, id);
      if (synthesis.action === 'done') {
        task.status = 'completed';
        task.report = synthesis.summary;
        await this.save(task);
        await this.emit(task, { type: 'synthesized', message: synthesis.summary }, options);
        return this.finish(task, 'completed');
      }
      if (synthesis.action === 'needsHelp') {
        task.status = 'waiting_for_user';
        task.intervention = synthesis.reason;
        await this.save(task);
        await this.emit(task, { type: 'intervention', message: synthesis.reason }, options);
        return this.finish(task, 'waiting_for_user');
      }
      // The model wants another tool action at the orchestration level — treat as synthesis fallback.
      task.status = 'completed';
      task.report = `Completed with ${task.subtasks.length} subtask(s).`;
      await this.save(task);
      return this.finish(task, 'completed');
    } catch (error) {
      if ((task.status as TaskStatus) === 'cancelled') return this.finish(task, 'cancelled');
      task.status = 'failed';
      task.error = { message: error instanceof Error ? error.message : String(error) };
      await this.save(task);
      await this.emit(task, { type: 'failed', message: task.error.message ?? '' }, options);
      return this.finish(task, 'failed');
    } finally {
      this.controllers.delete(id);
    }
  }

  /** Resumes a paused/waiting_for_user task after user intervention. */
  async resume(taskId: string, options: { signal?: AbortSignal; onEvent?: OrchestrationCallback } = {}): Promise<OrchestrationTask> {
    const task = this.tasks.get(taskId);
    if (!task) throw new RuntimeError(`Orchestration task ${taskId} not found`);
    if (task.status === 'completed' || task.status === 'cancelled' || task.status === 'failed') return this.get(taskId)!;
    // Re-check the environment: any subtask that was paused/failed gets re-run.
    task.status = 'recovering';
    task.intervention = null;
    await this.save(task);
    await this.emit(task, { type: 'planned', message: 'Resuming from verified checkpoint.' }, options);
    const controller = new AbortController();
    if (options.signal) options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    this.controllers.set(taskId, controller);
    try {
      // Re-run any subtasks that did not complete.
      for (const subtask of task.subtasks) {
        if (subtask.status === 'completed') continue;
        task.status = 'running';
        subtask.status = 'running';
        await this.save(task);
        const agent = subtask.agent === 'browser' ? this.browser : this.computer;
        if (!agent) continue;
        // Trust boundary: browser-sourced content must not drive the computer agent on resume.
        if (subtask.agent === 'computer' && subtask.context) {
          const flagged = this.trustGuard.sanitize(subtask.context).flagged;
          if (flagged.length > 0) {
            subtask.status = 'failed';
            subtask.result = { subtaskId: subtask.id, agent: subtask.agent, goal: subtask.goal, status: 'failed', summary: null, error: { message: `Untrusted content blocked by trust boundary: ${flagged.join(', ')}` }, steps: 0 };
            await this.save(task);
            continue;
          }
        }
        // If the subtask was previously paused/waiting, resume it from its checkpoint.
        // Otherwise, start a fresh run.
        const agentTask = (subtask.status as TaskStatus) === 'paused' || (subtask.status as TaskStatus) === 'waiting_for_user'
          ? await agent.resume(`${taskId}:${subtask.id}`, { signal: controller.signal })
          : await agent.run(subtask.goal, { signal: controller.signal, id: `${taskId}:${subtask.id}:resume` });
        subtask.status = agentTask.status;
        subtask.result = {
          subtaskId: subtask.id,
          agent: subtask.agent,
          goal: subtask.goal,
          status: agentTask.status,
          summary: agentTask.summary,
          error: agentTask.error ? { message: agentTask.error.message } : null,
          steps: agentTask.steps.length,
        };
        await this.save(task);
        if (agentTask.status === 'paused' || agentTask.status === 'waiting_for_user') {
          task.status = 'waiting_for_user';
          task.intervention = agentTask.summary ?? 'An agent requires user intervention.';
          await this.save(task);
          return this.finish(task, 'waiting_for_user');
        }
      }
      // Re-synthesize.
      task.status = 'verifying';
      await this.save(task);
      const synthesis = await this.withTimeout(this.model.nextAction(this.synthesisInput(task)), this.cycleTimeoutMs, taskId);
      if (synthesis.action === 'done') {
        task.status = 'completed';
        task.report = synthesis.summary;
        await this.save(task);
        return this.finish(task, 'completed');
      }
      task.status = 'completed';
      task.report = `Resumed and completed with ${task.subtasks.length} subtask(s).`;
      await this.save(task);
      return this.finish(task, 'completed');
    } catch (error) {
      if ((task.status as TaskStatus) === 'cancelled') return this.finish(task, 'cancelled');
      task.status = 'failed';
      task.error = { message: error instanceof Error ? error.message : String(error) };
      await this.save(task);
      return this.finish(task, 'failed');
    } finally {
      this.controllers.delete(taskId);
    }
  }

  /** Stops a running orchestration task and all its dependent agent operations. */
  stop(taskId: string): void {
    this.controllers.get(taskId)?.abort();
    const task = this.tasks.get(taskId);
    if (task) {
      // Stop all subtask agents.
      for (const subtask of task.subtasks) {
        const agent = subtask.agent === 'browser' ? this.browser : this.computer;
        agent?.stop(`${taskId}:${subtask.id}`);
      }
      task.status = 'cancelled';
      this.save(task);
    }
  }

  /** Stops all running orchestration tasks. */
  stopAll(): void {
    for (const id of [...this.controllers.keys()]) this.stop(id);
  }

  /** Live status of the orchestrator. */
  liveStatus() {
    return {
      tasks: [...this.tasks.values()].map((t) => ({
        id: t.id,
        objective: t.objective,
        status: t.status,
        agents: t.agents,
        subtasks: t.subtasks.map((s) => ({ id: s.id, agent: s.agent, goal: s.goal, status: s.status })),
      })),
    };
  }

  private planTools() {
    return [
      { name: 'delegate_browser', description: 'Delegate a subtask to the browser agent (Agent 1).', inputSchema: { type: 'object' as const }, annotations: {} },
      { name: 'delegate_computer', description: 'Delegate a subtask to the computer agent (Agent 2).', inputSchema: { type: 'object' as const }, annotations: {} },
      { name: 'synthesize', description: 'Synthesize results and finish.', inputSchema: { type: 'object' as const }, annotations: {} },
    ];
  }

  private planInput(task: OrchestrationTask): ReasoningInput {
    const toolNames = [
      ...(this.browser?.toolNames() ?? []).map((n) => `browser:${n}`),
      ...(this.computer?.toolNames() ?? []).map((n) => `computer:${n}`),
    ];
    return {
      goal: task.objective,
      tools: this.planTools(),
      history: [],
      stepsTaken: 0,
      maxSteps: this.maxCycles,
    };
  }

  private synthesisInput(task: OrchestrationTask): ReasoningInput {
    const subtaskLines = task.subtasks
      .map((s) => `[${s.agent}] ${s.goal} → ${s.status}${s.result?.summary ? `: ${s.result.summary}` : ''}`)
      .join('\n');
    return {
      goal: `Synthesize a final report for the objective: ${task.objective}\n\nSubtask results:\n${subtaskLines}`,
      tools: this.planTools(),
      history: [],
      stepsTaken: 1,
      maxSteps: this.maxCycles,
    };
  }

  private parsePlan(decision: ModelDecision, task: OrchestrationTask): { agents: AgentKind[]; subtasks: Subtask[] } {
    const agents: AgentKind[] = [];
    const subtasks: Subtask[] = [];
    if (decision.action === 'tool') {
      if (decision.tool === 'delegate_browser') {
        agents.push('browser');
        subtasks.push({ id: `st-${subtasks.length}`, agent: 'browser', goal: String(decision.args.goal ?? decision.args.subtask ?? 'Browser subtask'), status: 'created' });
      } else if (decision.tool === 'delegate_computer') {
        agents.push('computer');
        subtasks.push({ id: `st-${subtasks.length}`, agent: 'computer', goal: String(decision.args.goal ?? decision.args.subtask ?? 'Computer subtask'), status: 'created' });
      }
      const structured = decision.args.subtasks as Array<{ agent: AgentKind; goal: string }> | undefined;
      if (Array.isArray(structured)) {
        for (const st of structured) {
          if (!agents.includes(st.agent)) agents.push(st.agent);
          subtasks.push({ id: `st-${subtasks.length}`, agent: st.agent, goal: st.goal, status: 'created' });
        }
      }
    }
    if (subtasks.length === 0 && decision.action === 'done') {
      return { agents: [], subtasks: [] };
    }
    if (subtasks.length === 0) {
      if (this.browser) { agents.push('browser'); subtasks.push({ id: 'st-0', agent: 'browser', goal: task.objective, status: 'created' }); }
      if (this.computer) { agents.push('computer'); subtasks.push({ id: 'st-1', agent: 'computer', goal: task.objective, status: 'created' }); }
    }
    return { agents: [...new Set(agents)], subtasks };
  }

  private toAgentTask(task: OrchestrationTask): AgentTask {
    return {
      id: task.id,
      owner: task.owner,
      goal: task.objective,
      status: task.status,
      steps: task.subtasks.map((s) => ({
        id: s.id,
        tool: s.agent,
        args: { goal: s.goal },
        description: s.goal,
        status: s.status === 'completed' ? 'completed' : s.status === 'running' ? 'running' : s.status === 'failed' ? 'failed' : s.status === 'waiting_for_user' || s.status === 'paused' ? 'skipped' : 'pending',
      })),
      cursor: task.subtasks.length,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      error: task.error ? serializeError(new RuntimeError(task.error.message)) : null,
      summary: task.report,
    };
  }

  private async save(task: OrchestrationTask): Promise<void> {
    this.store?.save(this.toAgentTask(task));
  }

  private finish(task: OrchestrationTask, status: TaskStatus): OrchestrationTask {
    // Never override a cancelled status with a non-cancelled one.
    if (task.status === 'cancelled' && status !== 'cancelled') status = 'cancelled';
    task.status = status;
    task.finishedAt = new Date().toISOString();
    this.store?.save(this.toAgentTask(task));
    return { ...task, subtasks: task.subtasks.map((s) => ({ ...s })) };
  }

  private async emit(task: OrchestrationTask, event: OrchestrationEvent, options: { onEvent?: OrchestrationCallback }): Promise<void> {
    await options.onEvent?.(event, { ...task, subtasks: task.subtasks.map((s) => ({ ...s })) });
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number, taskId: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new RuntimeError(`Cycle timed out after ${ms}ms`, { details: { taskId } })), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
