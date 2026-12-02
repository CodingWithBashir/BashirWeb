/** A smart target (natural-language description or structured spec) understood by BashirWeb's smart interaction engine. */
export type WorkflowTarget = string | { text: string; role?: string; exact?: boolean; within?: string; near?: string; index?: number };

/** Element addressing: either a smart `target` or an explicit CSS/Playwright `selector`. */
export interface ElementRef {
  target?: WorkflowTarget;
  selector?: string;
}

/** Conditions used by `if`, `repeat.while` and `verify`. Exactly one predicate should be set (or `all`/`any`/`not`). */
export interface Condition {
  /** Element (smart target or selector) exists and is visible. */
  exists?: ElementRef;
  /** Page body text contains this string. */
  textContains?: string;
  /** Current URL contains this string, or matches `/regex/flags`. */
  urlMatches?: string;
  /** Page title contains this string. */
  titleContains?: string;
  /** Compares a variable (`vars.x`, `inputs.y`, `steps.id.output.z`). */
  variable?: { path: string; equals?: unknown; notEquals?: unknown; exists?: boolean; greaterThan?: number; lessThan?: number };
  all?: Condition[];
  any?: Condition[];
  not?: Condition;
}

export interface StepBase {
  /** Unique id (letters, digits, `_`, `-`). Generated from the index when omitted. */
  id?: string;
  name?: string;
  /** Per-step timeout in ms (default: workflow `stepTimeout`). */
  timeout?: number;
  /** Retries for transient failures. Never applied to steps classified as consequential. */
  retry?: { attempts: number; delay?: number };
  /** Record failure but continue with the next step. */
  continueOnError?: boolean;
  /** Store the step output in `vars[saveAs]`. */
  saveAs?: string;
  /** Require human approval before running this step (in addition to automatic classification). */
  requireApproval?: boolean;
}

export type ActionStep =
  | (StepBase & { type: 'navigate'; url: string; waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit' })
  | (StepBase & { type: 'back' | 'forward' | 'reload' })
  | (StepBase & ElementRef & { type: 'click'; button?: 'left' | 'right' | 'middle'; clickCount?: number })
  | (StepBase & ElementRef & { type: 'hover' })
  | (StepBase & ElementRef & { type: 'type'; text: string; delay?: number })
  | (StepBase & ElementRef & { type: 'fill'; value: string; sensitive?: boolean })
  | (StepBase & ElementRef & { type: 'select'; value: string | string[] })
  | (StepBase & ElementRef & { type: 'check' | 'uncheck' })
  | (StepBase & Partial<ElementRef> & { type: 'press'; key: string })
  | (StepBase & { type: 'fillForm'; data: Record<string, string | number | boolean | string[]>; form?: string | number })
  | (StepBase & { type: 'scroll'; to?: 'top' | 'bottom' | { x?: number; y?: number }; by?: { x?: number; y?: number }; selector?: string })
  | (StepBase & {
      type: 'wait';
      selector?: string;
      text?: string;
      url?: string;
      time?: number;
      networkIdle?: boolean;
      state?: 'attached' | 'detached' | 'visible' | 'hidden';
    })
  | (StepBase & { type: 'inspect'; limit?: number })
  | (StepBase & { type: 'extract'; format?: 'text' | 'markdown' | 'html' | 'json'; selector?: string; mainContent?: boolean })
  | (StepBase & { type: 'screenshot'; fullPage?: boolean; selector?: string; path?: string })
  | (StepBase & ElementRef & { type: 'download' })
  | (StepBase & ElementRef & { type: 'upload'; files: string | string[] })
  | (StepBase & { type: 'newTab'; url?: string })
  | (StepBase & { type: 'switchTab'; index?: number; urlContains?: string })
  | (StepBase & { type: 'closeTab'; index?: number });

export type ControlStep =
  | (StepBase & { type: 'if'; condition: Condition; then: WorkflowStep[]; else?: WorkflowStep[] })
  | (StepBase & { type: 'repeat'; times?: number; while?: Condition; maxIterations?: number; steps: WorkflowStep[] })
  | (StepBase & { type: 'retry'; attempts: number; delay?: number; steps: WorkflowStep[] })
  | (StepBase & { type: 'checkpoint' })
  | (StepBase & { type: 'verify'; condition: Condition; message?: string })
  | (StepBase & { type: 'set'; variable: string; value: unknown })
  | (StepBase & { type: 'log'; message: string });

export type WorkflowStep = ActionStep | ControlStep;
export type StepType = WorkflowStep['type'];

export interface WorkflowInput {
  type: 'string' | 'number' | 'boolean';
  required?: boolean;
  default?: string | number | boolean;
  description?: string;
  /** Values are redacted from logs and run history. */
  sensitive?: boolean;
}

export interface WorkflowPermissions {
  /** Allow download steps. Default false. */
  downloads?: boolean;
  /** Allow upload steps. Default false. */
  uploads?: boolean;
  /** Restrict navigation to these hosts (and subdomains). Empty = no extra restriction. */
  allowedDomains?: string[];
}

export interface WorkflowDefinition {
  /** Stable id (letters, digits, `_`, `-`, `.`). Generated when saving if omitted. */
  id?: string;
  name: string;
  description?: string;
  /** Definition version; managed by the store when saving. */
  version?: number;
  inputs?: Record<string, WorkflowInput>;
  permissions?: WorkflowPermissions;
  /** Total run timeout in ms (default 10 minutes). */
  timeout?: number;
  /** Default per-step timeout in ms (default 30 s). */
  stepTimeout?: number;
  /** Hard cap on executed steps, protecting against runaway loops (default 1000). */
  maxSteps?: number;
  steps: WorkflowStep[];
}

export type RunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout';

export interface StepResult {
  path: string;
  id: string;
  type: StepType;
  name: string | null;
  status: 'completed' | 'failed' | 'skipped';
  startedAt: string;
  durationMs: number;
  attempts: number;
  output?: unknown;
  error?: { code: string; message: string };
}

export interface RunLog {
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  step?: string;
}

export interface Checkpoint {
  name: string;
  /** Index of the top-level step after which execution resumes. */
  nextStep: number;
  vars: Record<string, unknown>;
  /** Opaque host state (e.g. URL and storage state) captured at the checkpoint. */
  state: unknown;
  at: string;
}

export interface WorkflowRunRecord {
  runId: string;
  workflowId: string;
  workflowName: string;
  workflowVersion: number;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  inputs: Record<string, unknown>;
  vars: Record<string, unknown>;
  steps: StepResult[];
  logs: RunLog[];
  checkpoints: Checkpoint[];
  executedSteps: number;
  error: { code: string; message: string } | null;
  resumedFrom: string | null;
  /** Snapshot of the definition that ran (needed for resume). */
  definition: WorkflowDefinition;
}

export interface StepContext {
  signal: AbortSignal;
  timeout: number;
  vars: Record<string, unknown>;
  permissions: WorkflowPermissions;
  log: (message: string, level?: RunLog['level']) => void;
}

/**
 * Executes action steps and evaluates page conditions. BashirWeb provides a browser-backed host;
 * custom hosts can drive anything (they are also used for testing the engine).
 */
export interface WorkflowHost {
  execute(step: ActionStep, ctx: StepContext): Promise<unknown>;
  evaluate(condition: Omit<Condition, 'all' | 'any' | 'not' | 'variable'>, ctx: StepContext): Promise<boolean>;
  /** Captures state at a checkpoint (must be JSON-serialisable). */
  snapshot?(): Promise<unknown>;
  /** Restores state captured by `snapshot` when resuming. */
  restore?(state: unknown, ctx: StepContext): Promise<void>;
}
