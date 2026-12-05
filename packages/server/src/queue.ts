import { CancelledError, RuntimeError, createId, serializeError, type SerializedError } from '@dream_engine/core';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

/** Events emitted for job lifecycle changes (used by the WebSocket progress stream). */
export interface JobEvent {
  jobId: string;
  owner: string;
  type: string;
  status: JobStatus;
  progress: Record<string, unknown> | null;
  result: unknown;
  error: SerializedError | null;
  timestamp: string;
}

/** A listener for {@link JobQueue} lifecycle events. */
export type JobEventListener = (event: JobEvent) => void;

export interface JobRecord {
  id: string;
  owner: string;
  type: string;
  status: JobStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  progress: Record<string, unknown> | null;
  result: unknown;
  error: SerializedError | null;
}

export type JobHandler = (ctx: { signal: AbortSignal; progress: (p: Record<string, unknown>) => void; jobId: string }) => Promise<unknown>;

interface InternalJob {
  record: JobRecord;
  handler: JobHandler;
  controller: AbortController;
  done: Promise<JobRecord>;
  resolve: (r: JobRecord) => void;
}

/**
 * In-process job queue with bounded worker concurrency, per-owner quotas, cancellation and result retention.
 */
export class JobQueue {
  private readonly jobs = new Map<string, InternalJob>();
  private readonly waiting: InternalJob[] = [];
  private readonly listeners = new Set<JobEventListener>();
  private running = 0;
  private closed = false;

  constructor(private readonly options: { concurrency: number; maxJobsPerOwner: number; retentionMs?: number; maxRetained?: number }) {}

  /** Subscribes to job lifecycle events. Returns an unsubscribe function. */
  subscribe(listener: JobEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(j: InternalJob): void {
    const event: JobEvent = {
      jobId: j.record.id,
      owner: j.record.owner,
      type: j.record.type,
      status: j.record.status,
      progress: j.record.progress,
      result: j.record.result,
      error: j.record.error,
      timestamp: new Date().toISOString(),
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A listener error must never break the job.
      }
    }
  }

  /** Number of queued + running jobs for an owner. */
  activeCount(owner: string): number {
    let n = 0;
    for (const j of this.jobs.values()) if (j.record.owner === owner && (j.record.status === 'queued' || j.record.status === 'running')) n++;
    return n;
  }

  enqueue(owner: string, type: string, handler: JobHandler): JobRecord {
    if (this.closed) throw new RuntimeError('Job queue is shutting down');
    if (this.activeCount(owner) >= this.options.maxJobsPerOwner)
      throw new RuntimeError(`Job quota exceeded (max ${this.options.maxJobsPerOwner} active jobs)`, { details: { quota: this.options.maxJobsPerOwner } });
    this.prune();
    let resolve!: (r: JobRecord) => void;
    const done = new Promise<JobRecord>((r) => (resolve = r));
    const job: InternalJob = {
      record: {
        id: createId('job'),
        owner,
        type,
        status: 'queued',
        createdAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
        progress: null,
        result: null,
        error: null,
      },
      handler,
      controller: new AbortController(),
      done,
      resolve,
    };
    this.jobs.set(job.record.id, job);
    this.waiting.push(job);
    this.pump();
    return job.record;
  }

  get(id: string, owner?: string): JobRecord | null {
    const j = this.jobs.get(id);
    if (!j || (owner !== undefined && j.record.owner !== owner)) return null;
    return j.record;
  }

  list(owner?: string): JobRecord[] {
    return [...this.jobs.values()].filter((j) => owner === undefined || j.record.owner === owner).map((j) => j.record);
  }

  wait(id: string): Promise<JobRecord> | null {
    return this.jobs.get(id)?.done ?? null;
  }

  cancel(id: string, owner?: string): boolean {
    const j = this.jobs.get(id);
    if (!j || (owner !== undefined && j.record.owner !== owner)) return false;
    if (j.record.status === 'queued') {
      const idx = this.waiting.indexOf(j);
      if (idx >= 0) this.waiting.splice(idx, 1);
      this.finish(j, 'cancelled', null, serializeError(new CancelledError('Job cancelled before it started')));
      return true;
    }
    if (j.record.status === 'running') {
      j.controller.abort(new CancelledError('Job cancelled'));
      return true;
    }
    return false;
  }

  stats(): { queued: number; running: number; total: number; concurrency: number } {
    return { queued: this.waiting.length, running: this.running, total: this.jobs.size, concurrency: this.options.concurrency };
  }

  private finish(j: InternalJob, status: JobStatus, result: unknown, error: SerializedError | null): void {
    j.record.status = status;
    j.record.result = result;
    j.record.error = error;
    j.record.finishedAt = new Date().toISOString();
    j.resolve(j.record);
    this.emit(j);
  }

  private pump(): void {
    while (this.running < this.options.concurrency && this.waiting.length) {
      const j = this.waiting.shift()!;
      this.running++;
      j.record.status = 'running';
      j.record.startedAt = new Date().toISOString();
      this.emit(j);
      j.handler({
        signal: j.controller.signal,
        jobId: j.record.id,
        progress: (p) => {
          j.record.progress = p;
          this.emit(j);
        },
      })
        .then((result) => this.finish(j, j.controller.signal.aborted ? 'cancelled' : 'completed', result, null))
        .catch((error: unknown) => this.finish(j, j.controller.signal.aborted ? 'cancelled' : 'failed', null, serializeError(error)))
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }

  private prune(): void {
    const retention = this.options.retentionMs ?? 3600_000;
    const max = this.options.maxRetained ?? 1000;
    const now = Date.now();
    const finished = [...this.jobs.values()].filter((j) => j.record.finishedAt);
    for (const j of finished) if (now - Date.parse(j.record.finishedAt!) > retention) this.jobs.delete(j.record.id);
    const remaining = [...this.jobs.values()].filter((j) => j.record.finishedAt);
    if (remaining.length > max) for (const j of remaining.slice(0, remaining.length - max)) this.jobs.delete(j.record.id);
  }

  /** Cancels everything and waits for running jobs to settle. */
  async close(): Promise<void> {
    this.closed = true;
    for (const j of [...this.waiting]) this.cancel(j.record.id);
    const running = [...this.jobs.values()].filter((j) => j.record.status === 'running');
    for (const j of running) j.controller.abort(new CancelledError('Server shutting down'));
    await Promise.allSettled(running.map((j) => j.done));
  }
}
