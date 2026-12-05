import { join } from 'node:path';
import {
  CancelledError,
  REDACTED,
  TimeoutError,
  WorkflowError,
  createId,
  formatIssues,
  hostMatches,
  silentLogger,
  sleep,
  toBashirWebError,
  withTimeout,
  type EventBus,
  type Logger,
} from '@dream_engine/core';
import { classifyAction, type ApprovalManager } from '@dream_engine/security';
import { JsonDocumentStore } from '@dream_engine/storage';
import type {
  ActionStep,
  Checkpoint,
  Condition,
  RunLog,
  RunStatus,
  StepContext,
  StepResult,
  WorkflowDefinition,
  WorkflowHost,
  WorkflowRunRecord,
  WorkflowStep,
} from './types.js';
import { validateWorkflow } from './validate.js';

interface StoredWorkflow {
  current: WorkflowDefinition;
  versions: Array<{ version: number; savedAt: string; definition: WorkflowDefinition }>;
}

export interface RunOptions {
  inputs?: Record<string, unknown>;
  signal?: AbortSignal;
  /** Overrides the workflow timeout (ms). */
  timeout?: number;
}

export interface ResumeOptions extends RunOptions {
  /** Restart from the first step when the run has no checkpoint. */
  fromStart?: boolean;
}

const DEFAULT_TIMEOUT = 10 * 60_000;
const DEFAULT_STEP_TIMEOUT = 30_000;
const DEFAULT_MAX_STEPS = 1000;

/** Signals a `verify` failure. */
export class VerificationError extends WorkflowError {}

function targetText(step: WorkflowStep): string {
  const t = (step as { target?: unknown }).target;
  if (typeof t === 'string') return t;
  if (t && typeof t === 'object' && 'text' in t) return String((t as { text: unknown }).text);
  return String((step as { selector?: unknown }).selector ?? '');
}

/** Resolves `a.b.c` against an object. */
export function getPath(scope: unknown, path: string): unknown {
  let cur: unknown = scope;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur !== 'object') return undefined;
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

/** Replaces `{{inputs.x}}`, `{{vars.y}}`, `{{steps.id.output.z}}` in every string of a value. */
export function interpolate<T>(value: T, scope: Record<string, unknown>): T {
  if (typeof value === 'string') {
    const whole = /^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/.exec(value);
    if (whole) {
      const v = getPath(scope, whole[1]!);
      if (v === undefined) throw new WorkflowError(`Unresolved template variable "${whole[1]}"`);
      return v as T;
    }
    return value.replace(PLACEHOLDER, (_, p: string) => {
      const v = getPath(scope, p);
      if (v === undefined) throw new WorkflowError(`Unresolved template variable "${p}"`);
      return typeof v === 'string' ? v : JSON.stringify(v);
    }) as T;
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, scope)) as T;
  if (value && typeof value === 'object') {
    // Nested step lists and conditions are interpolated when they execute.
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value))
      out[k] = k === 'steps' || k === 'then' || k === 'else' || k === 'condition' || k === 'while' ? v : interpolate(v, scope);
    return out as T;
  }
  return value;
}

/** A running workflow. */
export class WorkflowRun {
  readonly done: Promise<WorkflowRunRecord>;
  constructor(
    readonly record: WorkflowRunRecord,
    private readonly controller: AbortController,
    run: () => Promise<WorkflowRunRecord>,
  ) {
    // Start on the next microtask so the caller has the handle before execution begins.
    this.done = Promise.resolve().then(run);
  }
  get runId(): string {
    return this.record.runId;
  }
  get status(): RunStatus {
    return this.record.status;
  }
  cancel(): void {
    this.controller.abort(new CancelledError('Workflow cancelled'));
  }
}

/**
 * Validates, stores, versions and executes workflows with retries, timeouts, loop protection, checkpoints,
 * cancellation, approvals for sensitive steps and persisted run history.
 */
export class WorkflowEngine {
  private readonly defs: JsonDocumentStore<StoredWorkflow>;
  private readonly runs: JsonDocumentStore<WorkflowRunRecord>;
  private readonly active = new Map<string, WorkflowRun>();
  private readonly logger: Logger;

  constructor(private readonly options: { directory: string; events: EventBus; approvals: ApprovalManager; logger?: Logger; maxHistory?: number }) {
    this.defs = new JsonDocumentStore(join(options.directory, 'definitions'));
    this.runs = new JsonDocumentStore(join(options.directory, 'runs'), { sensitive: true });
    this.logger = options.logger ?? silentLogger;
  }

  validate(definition: unknown) {
    return validateWorkflow(definition);
  }

  private assertValid(definition: unknown): asserts definition is WorkflowDefinition {
    const r = validateWorkflow(definition);
    if (!r.valid) throw new WorkflowError(`Invalid workflow: ${formatIssues(r.issues)}`, { details: { issues: r.issues } });
  }

  /** Saves a definition. Saving an existing id with different steps creates a new version. */
  save(definition: WorkflowDefinition): WorkflowDefinition {
    this.assertValid(definition);
    const id = definition.id ?? createId('wf');
    const existing = this.defs.has(id) ? this.defs.get(id) : undefined;
    const { version: _v, ...body } = definition;
    if (existing) {
      const { version: _cv, ...currentBody } = existing.current;
      if (JSON.stringify(currentBody) === JSON.stringify({ ...body, id })) return existing.current;
    }
    const version = existing ? existing.current.version! + 1 : 1;
    const def: WorkflowDefinition = { ...body, id, version };
    const stored: StoredWorkflow = {
      current: def,
      versions: [...(existing?.versions ?? []), { version, savedAt: new Date().toISOString(), definition: def }].slice(-50),
    };
    this.defs.save(id, stored);
    return def;
  }

  get(id: string, version?: number): WorkflowDefinition | null {
    const s = this.defs.has(id) ? this.defs.get(id) : undefined;
    if (!s) return null;
    if (version === undefined) return s.current;
    return s.versions.find((v) => v.version === version)?.definition ?? null;
  }

  versions(id: string): Array<{ version: number; savedAt: string }> {
    const s = this.defs.has(id) ? this.defs.get(id) : undefined;
    return s ? s.versions.map((v) => ({ version: v.version, savedAt: v.savedAt })) : [];
  }

  list(): Array<{ id: string; name: string; version: number; steps: number; description: string | null }> {
    return this.defs.list().flatMap((id) => {
      const s = this.defs.get(id);
      return s
        ? [{ id, name: s.current.name, version: s.current.version ?? 1, steps: s.current.steps.length, description: s.current.description ?? null }]
        : [];
    });
  }

  delete(id: string): boolean {
    return this.defs.delete(id);
  }

  /** Exports a definition as portable JSON. */
  export(id: string, version?: number): string {
    const def = this.get(id, version);
    if (!def) throw new WorkflowError(`Workflow not found: ${id}`);
    return JSON.stringify({ format: 'bashirweb.workflow', formatVersion: 1, workflow: def }, null, 2);
  }

  /** Imports (validates and saves) a definition exported with `export` or a bare definition. */
  import(json: string | object): WorkflowDefinition {
    let data: unknown = json;
    if (typeof json === 'string') {
      try {
        data = JSON.parse(json);
      } catch (error) {
        throw new WorkflowError(`Invalid workflow JSON: ${(error as Error).message}`);
      }
    }
    const wrapped = data as { format?: unknown; workflow?: unknown };
    const def = wrapped && wrapped.format === 'bashirweb.workflow' ? wrapped.workflow : data;
    return this.save(def as WorkflowDefinition);
  }

  /** Run history (most recent first). */
  history(
    options: { workflowId?: string; limit?: number } = {},
  ): Array<Omit<WorkflowRunRecord, 'steps' | 'logs' | 'definition' | 'checkpoints' | 'vars'> & { stepCount: number }> {
    const out = this.runs
      .list()
      .flatMap((id) => {
        const r = this.runs.get(id);
        return r && (!options.workflowId || r.workflowId === options.workflowId) ? [r] : [];
      })
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, options.limit ?? 50);
    return out.map(({ steps, logs: _l, definition: _d, checkpoints: _c, vars: _v, ...rest }) => ({ ...rest, stepCount: steps.length }));
  }

  getRun(runId: string): WorkflowRunRecord | null {
    return this.active.get(runId)?.record ?? (this.runs.has(runId) ? (this.runs.get(runId) ?? null) : null);
  }

  activeRuns(): string[] {
    return [...this.active.keys()];
  }

  cancel(runId: string): boolean {
    const r = this.active.get(runId);
    if (!r) return false;
    r.cancel();
    return true;
  }

  /** Starts a run of a saved workflow (by id) or an inline definition. */
  start(workflow: string | WorkflowDefinition, host: WorkflowHost, options: RunOptions = {}): WorkflowRun {
    const def = typeof workflow === 'string' ? this.get(workflow) : workflow;
    if (!def) throw new WorkflowError(`Workflow not found: ${String(workflow)}`);
    this.assertValid(def);
    const inputs = this.resolveInputs(def, options.inputs ?? {});
    return this.launch(def, host, { inputs, vars: {}, startAt: 0, resumedFrom: null, checkpoint: null }, options);
  }

  /** Runs and waits for the result. */
  async run(workflow: string | WorkflowDefinition, host: WorkflowHost, options: RunOptions = {}): Promise<WorkflowRunRecord> {
    return this.start(workflow, host, options).done;
  }

  /** Resumes a failed/cancelled/timed-out run from its last checkpoint. */
  resume(runId: string, host: WorkflowHost, options: ResumeOptions = {}): WorkflowRun {
    const prev = this.getRun(runId);
    if (!prev) throw new WorkflowError(`Run not found: ${runId}`);
    if (prev.status === 'running' || prev.status === 'pending') throw new WorkflowError(`Run ${runId} is still ${prev.status}`);
    if (prev.status === 'completed') throw new WorkflowError(`Run ${runId} already completed`);
    const cp = prev.checkpoints.at(-1) ?? null;
    if (!cp && !options.fromStart) throw new WorkflowError(`Run ${runId} has no checkpoint; pass fromStart: true to rerun from the beginning`);
    const inputs = this.resolveInputs(prev.definition, { ...prev.inputs, ...(options.inputs ?? {}) }, true);
    return this.launch(
      prev.definition,
      host,
      { inputs, vars: cp ? { ...cp.vars } : {}, startAt: cp?.nextStep ?? 0, resumedFrom: runId, checkpoint: cp },
      options,
    );
  }

  private resolveInputs(def: WorkflowDefinition, given: Record<string, unknown>, resuming = false): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const specs = def.inputs ?? {};
    for (const k of Object.keys(given)) if (!(k in specs)) throw new WorkflowError(`Unknown workflow input "${k}"`);
    for (const [name, spec] of Object.entries(specs)) {
      let v = given[name] ?? (spec.default === REDACTED ? undefined : spec.default);
      if (resuming && spec.sensitive && v === REDACTED) v = undefined;
      if (v === undefined) {
        if (spec.required)
          throw new WorkflowError(`Missing required input "${name}"${resuming && spec.sensitive ? ' (sensitive inputs are not stored; pass it again)' : ''}`);
        continue;
      }
      if (spec.type === 'number' && typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) v = Number(v);
      if (spec.type === 'boolean' && (v === 'true' || v === 'false')) v = v === 'true';
      if (typeof v !== spec.type) throw new WorkflowError(`Input "${name}" must be a ${spec.type}`);
      out[name] = v;
    }
    return out;
  }

  private launch(
    def: WorkflowDefinition,
    host: WorkflowHost,
    start: { inputs: Record<string, unknown>; vars: Record<string, unknown>; startAt: number; resumedFrom: string | null; checkpoint: Checkpoint | null },
    options: RunOptions,
  ): WorkflowRun {
    const controller = new AbortController();
    if (options.signal) {
      if (options.signal.aborted) controller.abort(new CancelledError('Workflow cancelled'));
      else options.signal.addEventListener('abort', () => controller.abort(new CancelledError('Workflow cancelled')), { once: true });
    }
    const workflowId = def.id ?? 'inline';
    const sensitiveValues = Object.entries(def.inputs ?? {})
      .filter(([k, s]) => s.sensitive && typeof start.inputs[k] === 'string' && (start.inputs[k] as string).length > 0)
      .map(([k]) => start.inputs[k] as string);
    const record: WorkflowRunRecord = {
      runId: createId('run'),
      workflowId,
      workflowName: def.name,
      workflowVersion: def.version ?? 1,
      status: 'pending',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: 0,
      inputs: start.inputs,
      vars: start.vars,
      steps: [],
      logs: [],
      checkpoints: start.checkpoint ? [start.checkpoint] : [],
      executedSteps: 0,
      error: null,
      resumedFrom: start.resumedFrom,
      definition: def,
    };
    const exec = new Execution(
      def,
      host,
      record,
      controller.signal,
      this.options.approvals,
      sensitiveValues,
      () => this.persist(record, def, sensitiveValues),
      this.logger,
    );
    const run = new WorkflowRun(record, controller, async () => {
      this.active.set(record.runId, run);
      const timeout = options.timeout ?? def.timeout ?? DEFAULT_TIMEOUT;
      const timer = setTimeout(() => controller.abort(new TimeoutError(`Workflow timed out after ${timeout}ms`)), timeout);
      record.status = 'running';
      this.options.events.emit('workflow:started', { workflowId, runId: record.runId, name: def.name });
      const t0 = Date.now();
      try {
        if (start.checkpoint && host.restore) {
          exec.log(`Resuming from checkpoint "${start.checkpoint.name}" of run ${start.resumedFrom}`);
          await host.restore(start.checkpoint.state, exec.context(def.stepTimeout ?? DEFAULT_STEP_TIMEOUT));
        }
        await exec.runSteps(def.steps, '', start.startAt, true);
        record.status = 'completed';
      } catch (error) {
        const reason = controller.signal.reason as unknown;
        const e = controller.signal.aborted && reason instanceof Error ? toBashirWebError(reason) : toBashirWebError(error);
        record.status = e instanceof TimeoutError && controller.signal.aborted ? 'timeout' : e.code === 'CANCELLED' ? 'cancelled' : 'failed';
        record.error = { code: e.code, message: e.message };
        exec.log(`Run ${record.status}: ${e.message}`, 'error');
      } finally {
        clearTimeout(timer);
        record.finishedAt = new Date().toISOString();
        record.durationMs = Date.now() - t0;
        this.persist(record, def, sensitiveValues);
        this.active.delete(record.runId);
        this.prune();
      }
      if (record.status === 'completed') this.options.events.emit('workflow:completed', { workflowId, runId: record.runId, duration: record.durationMs });
      else this.options.events.emit('workflow:failed', { workflowId, runId: record.runId, error: record.error?.message ?? record.status });
      return record;
    });
    return run;
  }

  private persist(record: WorkflowRunRecord, def: WorkflowDefinition, sensitiveValues: string[]): void {
    const redactDeep = (v: unknown): unknown => {
      if (typeof v === 'string') return sensitiveValues.reduce((s, secret) => s.split(secret).join(REDACTED), v);
      if (Array.isArray(v)) return v.map(redactDeep);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)]));
      return v;
    };
    const inputs = Object.fromEntries(Object.entries(record.inputs).map(([k, v]) => [k, def.inputs?.[k]?.sensitive ? REDACTED : v]));
    const { definition: rawDef, ...rest } = record;
    // Sensitive input defaults are never written to disk.
    const definition: WorkflowDefinition = rawDef.inputs
      ? {
          ...rawDef,
          inputs: Object.fromEntries(
            Object.entries(rawDef.inputs).map(([k, spec]) => [k, spec.sensitive && spec.default !== undefined ? { ...spec, default: REDACTED } : spec]),
          ),
        }
      : rawDef;
    const safe = redactDeep({ ...rest, inputs: {} }) as Omit<WorkflowRunRecord, 'definition'>;
    try {
      this.runs.save(record.runId, { ...safe, inputs, definition });
    } catch (error) {
      this.logger.warn('failed to persist workflow run', { runId: record.runId, error: (error as Error).message });
    }
  }

  private prune(): void {
    const max = this.options.maxHistory ?? 500;
    const ids = this.runs.list();
    if (ids.length <= max) return;
    const sorted = ids.map((id) => ({ id, at: this.runs.get(id)?.startedAt ?? '' })).sort((a, b) => a.at.localeCompare(b.at));
    for (const r of sorted.slice(0, ids.length - max)) this.runs.delete(r.id);
  }
}

/** Executes one run. */
class Execution {
  /** Number of consequential actions that completed; used to stop block retries from repeating them. */
  private consequentialCompleted = 0;

  constructor(
    private readonly def: WorkflowDefinition,
    private readonly host: WorkflowHost,
    private readonly record: WorkflowRunRecord,
    private readonly signal: AbortSignal,
    private readonly approvals: ApprovalManager,
    private readonly sensitiveValues: string[],
    private readonly persist: () => void,
    private readonly logger: Logger,
  ) {}

  log(message: string, level: RunLog['level'] = 'info', step?: string): void {
    const clean = this.sensitiveValues.reduce((s, secret) => s.split(secret).join(REDACTED), message);
    this.record.logs.push({ at: new Date().toISOString(), level, message: clean, ...(step ? { step } : {}) });
    if (this.record.logs.length > 2000) this.record.logs.splice(0, this.record.logs.length - 2000);
    this.logger[level === 'info' ? 'debug' : level](clean, { runId: this.record.runId });
  }

  context(timeout: number, signal = this.signal, step?: string): StepContext {
    return { signal, timeout, vars: this.record.vars, permissions: this.def.permissions ?? {}, log: (m, l) => this.log(m, l ?? 'info', step) };
  }

  private scope(): Record<string, unknown> {
    const steps: Record<string, unknown> = {};
    for (const s of this.record.steps) steps[s.id] = { status: s.status, output: s.output };
    return { inputs: this.record.inputs, vars: this.record.vars, steps };
  }

  private throwIfAborted(): void {
    if (this.signal.aborted) {
      const r = this.signal.reason as unknown;
      throw r instanceof Error ? r : new CancelledError('Workflow cancelled');
    }
  }

  async runSteps(steps: WorkflowStep[], prefix: string, startAt = 0, topLevel = false): Promise<void> {
    for (let i = startAt; i < steps.length; i++) {
      this.throwIfAborted();
      const step = steps[i]!;
      const path = prefix ? `${prefix}.${i}` : String(i);
      await this.runStep(step, path);
      if (topLevel && step.type === 'checkpoint') {
        const state = this.host.snapshot ? await this.host.snapshot() : null;
        this.record.checkpoints.push({
          name: step.name ?? step.id ?? `checkpoint-${i}`,
          nextStep: i + 1,
          vars: structuredClone(this.record.vars),
          state,
          at: new Date().toISOString(),
        });
        if (this.record.checkpoints.length > 20) this.record.checkpoints.splice(0, this.record.checkpoints.length - 20);
      }
      if (topLevel) this.persist();
    }
  }

  private async evaluate(condition: Condition, stepTimeout: number): Promise<boolean> {
    this.throwIfAborted();
    if (condition.all) {
      for (const c of condition.all) if (!(await this.evaluate(c, stepTimeout))) return false;
      return true;
    }
    if (condition.any) {
      for (const c of condition.any) if (await this.evaluate(c, stepTimeout)) return true;
      return false;
    }
    if (condition.not) return !(await this.evaluate(condition.not, stepTimeout));
    if (condition.variable) {
      const v = condition.variable;
      const val = getPath(this.scope(), v.path);
      if (v.exists !== undefined) return v.exists ? val !== undefined && val !== null : val === undefined || val === null;
      if ('equals' in v) return JSON.stringify(val) === JSON.stringify(interpolate(v.equals, this.scope()));
      if ('notEquals' in v) return JSON.stringify(val) !== JSON.stringify(interpolate(v.notEquals, this.scope()));
      if (v.greaterThan !== undefined) return typeof val === 'number' && val > v.greaterThan;
      if (v.lessThan !== undefined) return typeof val === 'number' && val < v.lessThan;
      return Boolean(val);
    }
    const resolved = interpolate(condition, this.scope());
    return withTimeout(this.host.evaluate(resolved, this.context(stepTimeout)), stepTimeout, 'Condition', this.signal);
  }

  private bumpCounter(): void {
    this.record.executedSteps++;
    const max = this.def.maxSteps ?? DEFAULT_MAX_STEPS;
    if (this.record.executedSteps > max) throw new WorkflowError(`Workflow exceeded maxSteps (${max}); aborting to prevent a runaway loop`);
  }

  private isConsequential(step: WorkflowStep): boolean {
    if (step.type === 'click' || step.type === 'press' || step.type === 'fillForm') {
      const text = `${step.name ?? ''} ${targetText(step)} ${step.type === 'press' ? step.key : ''}`;
      return classifyAction(text).consequential;
    }
    return step.type === 'download';
  }

  private checkPermissions(step: ActionStep): void {
    const perms = this.def.permissions ?? {};
    if (step.type === 'download' && !perms.downloads) throw new WorkflowError('Download steps are not permitted by this workflow (permissions.downloads)');
    if (step.type === 'upload' && !perms.uploads) throw new WorkflowError('Upload steps are not permitted by this workflow (permissions.uploads)');
    const url = step.type === 'navigate' ? step.url : step.type === 'newTab' ? step.url : undefined;
    if (url && perms.allowedDomains?.length) {
      let host: string;
      try {
        host = new URL(url).hostname;
      } catch {
        throw new WorkflowError(`Invalid URL: ${url}`);
      }
      if (!perms.allowedDomains.some((d) => hostMatches(host, d) || hostMatches(host, `*.${d}`)))
        throw new WorkflowError(`Navigation to ${host} is outside the workflow's allowedDomains`);
    }
  }

  private async runStep(raw: WorkflowStep, path: string): Promise<void> {
    this.bumpCounter();
    const id = raw.id ?? `step-${path.replace(/\./g, '-')}`;
    const stepTimeout = raw.timeout ?? this.def.stepTimeout ?? DEFAULT_STEP_TIMEOUT;
    const result: StepResult = {
      path,
      id,
      type: raw.type,
      name: raw.name ?? null,
      status: 'completed',
      startedAt: new Date().toISOString(),
      durationMs: 0,
      attempts: 0,
    };
    const t0 = Date.now();
    try {
      switch (raw.type) {
        case 'if': {
          result.attempts = 1;
          const ok = await this.evaluate(raw.condition, stepTimeout);
          result.output = { branch: ok ? 'then' : raw.else ? 'else' : 'none' };
          this.record.steps.push(result);
          if (ok) await this.runSteps(raw.then, `${path}.then`);
          else if (raw.else) await this.runSteps(raw.else, `${path}.else`);
          break;
        }
        case 'repeat': {
          this.record.steps.push(result);
          let n = 0;
          const max = raw.times ?? raw.maxIterations ?? 1;
          while (n < max) {
            if (raw.while && !(await this.evaluate(raw.while, stepTimeout))) break;
            this.record.vars['iteration'] = n;
            await this.runSteps(raw.steps, `${path}.steps`);
            n++;
          }
          if (raw.while && n >= max && (await this.evaluate(raw.while, stepTimeout)))
            this.log(`repeat reached maxIterations (${max}) while condition still true`, 'warn', id);
          result.attempts = n;
          result.output = { iterations: n };
          break;
        }
        case 'retry': {
          this.record.steps.push(result);
          for (let attempt = 1; ; attempt++) {
            result.attempts = attempt;
            const before = this.consequentialCompleted;
            try {
              await this.runSteps(raw.steps, `${path}.steps`);
              break;
            } catch (error) {
              const e = toBashirWebError(error);
              if (this.consequentialCompleted > before) {
                this.log(`retry block not repeated: a consequential action already completed in attempt ${attempt}`, 'warn', id);
                throw e;
              }
              if (attempt >= raw.attempts || e.code === 'CANCELLED' || e.code === 'APPROVAL_REQUIRED' || e.code === 'SECURITY' || this.signal.aborted) throw e;
              this.log(`retry block attempt ${attempt} failed: ${e.message}`, 'warn', id);
              await sleep(raw.delay ?? 500, this.signal);
            }
          }
          break;
        }
        case 'checkpoint':
          result.attempts = 1;
          this.record.steps.push(result);
          this.log(`checkpoint ${raw.name ?? id}`, 'info', id);
          break;
        case 'verify': {
          result.attempts = 1;
          this.record.steps.push(result);
          const ok = await this.evaluate(raw.condition, stepTimeout);
          result.output = { passed: ok };
          if (!ok) throw new VerificationError(raw.message ?? `Verification failed at step ${id}`, { details: { step: id } });
          break;
        }
        case 'set':
          result.attempts = 1;
          this.record.steps.push(result);
          this.record.vars[raw.variable] = interpolate(raw.value, this.scope());
          break;
        case 'log':
          result.attempts = 1;
          this.record.steps.push(result);
          this.log(interpolate(raw.message, this.scope()), 'info', id);
          break;
        default:
          this.record.steps.push(result);
          await this.runAction(raw, result, stepTimeout, id);
      }
      if (raw.saveAs && result.output !== undefined) this.record.vars[raw.saveAs] = result.output;
    } catch (error) {
      const e = toBashirWebError(error);
      if (!this.record.steps.includes(result)) this.record.steps.push(result);
      result.status = 'failed';
      result.error = { code: e.code, message: e.message };
      result.durationMs = Date.now() - t0;
      if (raw.continueOnError && e.code !== 'CANCELLED' && !this.signal.aborted && !(e instanceof WorkflowError && /maxSteps/.test(e.message))) {
        this.log(`step ${id} failed (continuing): ${e.message}`, 'warn', id);
        return;
      }
      throw e;
    }
    result.durationMs = Date.now() - t0;
  }

  private async runAction(raw: ActionStep, result: StepResult, stepTimeout: number, id: string): Promise<void> {
    const step = interpolate(raw, this.scope());
    this.checkPermissions(step);
    const consequential = this.isConsequential(step);
    if (step.requireApproval) {
      const cls = classifyAction(step.name, targetText(step));
      await this.approvals.require({
        action: step.type,
        target: targetText(step) || step.type,
        categories: cls.categories,
        reasons: cls.reasons.length ? cls.reasons : ['step marked requireApproval'],
        details: { workflow: this.def.name, step: id },
      });
    }
    const attempts = consequential ? 1 : Math.max(1, step.retry?.attempts ?? 1);
    if (consequential && (step.retry?.attempts ?? 1) > 1) this.log(`step ${id} looks consequential; automatic retries disabled`, 'warn', id);
    for (let attempt = 1; ; attempt++) {
      result.attempts = attempt;
      const child = new AbortController();
      const onAbort = () => child.abort(this.signal.reason);
      this.signal.addEventListener('abort', onAbort, { once: true });
      try {
        const out = await withTimeout(
          this.host.execute(step, this.context(stepTimeout, child.signal, id)),
          stepTimeout,
          `Step ${id} (${step.type})`,
          this.signal,
        );
        if (out !== undefined) result.output = out;
        if (consequential) this.consequentialCompleted++;
        return;
      } catch (error) {
        child.abort(error);
        const e = toBashirWebError(error);
        const retryable = e.retryable || e.code === 'TIMEOUT' || e.code === 'ELEMENT_NOT_FOUND' || e.code === 'INTERACTION' || e.code === 'NAVIGATION';
        if (
          attempt >= attempts ||
          !retryable ||
          this.signal.aborted ||
          e.code === 'APPROVAL_REQUIRED' ||
          e.code === 'AMBIGUOUS_ELEMENT' ||
          e.code === 'SECURITY'
        )
          throw e;
        this.log(`step ${id} attempt ${attempt} failed: ${e.message}; retrying`, 'warn', id);
        await sleep(step.retry?.delay ?? 500, this.signal);
      } finally {
        this.signal.removeEventListener('abort', onAbort);
      }
    }
  }
}
