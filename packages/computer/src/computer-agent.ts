import { ConfigurationError, RuntimeError, serializeError, type SerializedError } from '@bashirweb/core';
import { ToolRegistry, type AgentResult } from '@bashirweb/agent';
import { CollaborationOrchestrator, type ReasoningModel, type ProgressCallback, type StepRecord } from '@bashirweb/agent';
import { TaskStore, type AgentTask } from '@bashirweb/agent';
import { PermissionGate, type PermissionLevel } from './permission.js';
import { AuditedGate } from './security-review.js';
import { createFilesystemTools, type FilesystemHost } from './filesystem.js';
import { createTerminalTools, type TerminalHost } from './terminal.js';

export type { PermissionLevel, PermissionGate } from './permission.js';
export { PERMISSION_LEVELS } from './permission.js';

/** Options for constructing a {@link ComputerAgent}. */
export interface ComputerAgentOptions {
  /** Initial permission level. Default 'observe' (read-only, least privilege). */
  level?: PermissionLevel;
  /** Root directories that filesystem/terminal operations are confined to. Default: [cwd]. */
  roots?: string[];
  /** Working directory for filesystem/terminal operations. Default: process.cwd(). */
  cwd?: string;
  /** Allowlisted (safe) commands for the execute-safe level. */
  commandAllowlist?: string[];
  /** Audit callback for every permission check (for logging/monitoring). */
  onAudit?: (entry: { at: string; action: string; level: PermissionLevel; allowed: boolean; reason?: string; detail?: string }) => void;
  /** Maximum bytes to read from a file. Default 256 KB. */
  maxReadBytes?: number;
  /** Maximum bytes of command output. Default 64 KB. */
  maxOutputBytes?: number;
  /** Command timeout in ms. Default 30000. */
  timeoutMs?: number;
  /** Maximum reasoning steps. Default 25. */
  maxSteps?: number;
  /** Per-step timeout in ms. */
  stepTimeoutMs?: number;
  /** Persist tasks to a TaskStore (enables resume after restart). */
  store?: TaskStore;
  /** Audit callback for every permission check (for logging/monitoring). */
}

/**
 * **Agent 2 — the local computer agent.**
 *
 * An autonomous agent that operates on the local machine through permission-gated
 * filesystem and terminal tools. It uses the same provider-agnostic reasoning loop as
 * Agent 1: a {@link ReasoningModel} decides which tool to call, the {@link ToolRegistry}
 * executes it (after the permission gate checks it), and the observation is fed back.
 *
 * The agent is **least-privilege by default** (level `observe`: read-only, no writes,
 * no execution, no network). Privileged levels require explicit configuration.
 *
 * **No AI is hardcoded** — constructing the agent without a model is allowed (the tool
 * layer works standalone); calling {@link run} without a model throws a
 * {@link ConfigurationError} rather than falling back to a default.
 */
export class ComputerAgent {
  readonly gate: AuditedGate;
  private readonly cwd: string;
  private readonly roots: string[];
  private readonly tools: ToolRegistry;
  private readonly orchestrator: CollaborationOrchestrator;
  private readonly model?: ReasoningModel;
  private readonly maxSteps: number;
  private readonly stepHandlers = new Map<string, ProgressCallback>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(model?: ReasoningModel, options: ComputerAgentOptions = {}) {
    this.model = model;
    this.maxSteps = options.maxSteps ?? 25;
    const cwd = options.cwd ?? process.cwd();
    this.cwd = cwd;
    this.roots = options.roots ?? [cwd];

    this.gate = new AuditedGate(options.level ?? 'observe', {
      roots: this.roots,
      commandAllowlist: options.commandAllowlist,
      onAudit: options.onAudit,
    });

    const fsHost: FilesystemHost = { gate: this.gate, cwd, maxReadBytes: options.maxReadBytes, maxList: 200 };
    const termHost: TerminalHost = { gate: this.gate, cwd, maxOutputBytes: options.maxOutputBytes, timeoutMs: options.timeoutMs };

    this.tools = mergeRegistries(createFilesystemTools(fsHost), createTerminalTools(termHost));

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
    if (!this.model) throw new ConfigurationError('ComputerAgent requires a ReasoningModel to run tasks. No default model is hardcoded.');
    return this.model;
  }

  /** The combined tool registry. */
  toolRegistry(): ToolRegistry {
    return this.tools;
  }

  /** The list of tool names available to the agent. */
  toolNames(): string[] {
    return this.tools.list().map((t) => t.name);
  }

  /** Runs a goal through the permission-gated reasoning loop. */
  async run(goal: string, options: { signal?: AbortSignal; onStep?: ProgressCallback; id?: string } = {}): Promise<AgentTask> {
    if (options.onStep) this.stepHandlers.set(options.id ?? goal, options.onStep);
    try {
      return await this.orchestrator.run(goal, {
        signal: options.signal,
        onStep: (step, task) => {
          const handler = this.stepHandlers.get(options.id ?? goal);
          return handler?.(step, task);
        },
        id: options.id,
      });
    } finally {
      this.stepHandlers.delete(options.id ?? goal);
    }
  }

  /** Resumes a paused task. */
  async resume(taskId: string, options: { signal?: AbortSignal; onStep?: ProgressCallback } = {}): Promise<AgentTask> {
    return this.orchestrator.resume(taskId, { signal: options.signal, onStep: options.onStep });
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
  }
}

/** Merges two tool registries into a single registry. */
export function mergeRegistries(a: ToolRegistry, b: ToolRegistry): ToolRegistry {
  const merged = new ToolRegistry();
  for (const tool of a.list()) {
    const def = a.get(tool.name);
    if (def) merged.register(def);
  }
  for (const tool of b.list()) {
    const def = b.get(tool.name);
    if (def) merged.register(def);
  }
  return merged;
}

// Re-export for convenience.
export type { AgentResult };
export { serializeError, type SerializedError };
