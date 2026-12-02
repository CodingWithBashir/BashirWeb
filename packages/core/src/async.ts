import { CancelledError, TimeoutError, toBashirWebError, type BashirWebError } from './errors.js';

/** Throws CancelledError when the signal is aborted. */
export function throwIfAborted(signal: AbortSignal | undefined, message?: string): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error && signal.reason.name === 'CancelledError' ? signal.reason : new CancelledError(message ?? 'Operation was cancelled');
  }
}

/** Sleeps for `ms`, rejecting early with CancelledError when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Races a promise against a timeout and optional abort signal. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label = 'Operation', signal?: AbortSignal): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(`${label} timed out after ${ms}ms`, { details: { timeout: ms } })), ms);
        if (signal) {
          onAbort = () => reject(new CancelledError(`${label} was cancelled`));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export interface RetryPolicy {
  /** Total attempts including the first. Default 3. */
  attempts?: number;
  /** Initial delay in ms. Default 250. */
  delay?: number;
  /** Exponential backoff factor. Default 2. */
  factor?: number;
  /** Maximum delay in ms. Default 5000. */
  maxDelay?: number;
  /** Decides whether an error is retryable. Default: `error.retryable`. */
  shouldRetry?: (error: BashirWebError, attempt: number) => boolean;
  /** Called before each retry. */
  onRetry?: (error: BashirWebError, attempt: number, delay: number) => void;
  signal?: AbortSignal;
}

/**
 * Retries an operation according to the policy. Only errors classified as retryable are retried by default,
 * so irreversible actions (which should throw non-retryable errors) are never repeated automatically.
 */
export async function retry<T>(operation: (attempt: number) => Promise<T>, policy: RetryPolicy = {}): Promise<T> {
  const attempts = Math.max(1, policy.attempts ?? 3);
  const factor = policy.factor ?? 2;
  const maxDelay = policy.maxDelay ?? 5000;
  let delay = policy.delay ?? 250;
  let lastError: BashirWebError | undefined;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    throwIfAborted(policy.signal);
    try {
      return await operation(attempt);
    } catch (raw) {
      const error = toBashirWebError(raw);
      lastError = error;
      const retryable = policy.shouldRetry ? policy.shouldRetry(error, attempt) : error.retryable;
      if (!retryable || attempt === attempts || error.code === 'CANCELLED') throw error;
      policy.onRetry?.(error, attempt, delay);
      await sleep(delay, policy.signal);
      delay = Math.min(maxDelay, delay * factor);
    }
  }
  throw lastError ?? new Error('retry: unreachable');
}

/** Limits concurrent execution of async tasks. */
export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Semaphore limit must be a positive integer');
  }

  get pending(): number {
    return this.waiters.length;
  }
  get running(): number {
    return this.active;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    throwIfAborted(signal);
    if (this.active < this.limit) {
      this.active++;
      return this.releaser();
    }
    await new Promise<void>((resolve, reject) => {
      const waiter = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new CancelledError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(waiter);
    });
    this.active++;
    return this.releaser();
  }

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await task();
    } finally {
      release();
    }
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.waiters.shift()?.();
    };
  }
}

/** Deduplicates concurrent calls with the same key so only one underlying operation runs. */
export class InflightDeduper<T> {
  private readonly inflight = new Map<string, Promise<T>>();

  run(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const promise = task().finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }

  get size(): number {
    return this.inflight.size;
  }
}
