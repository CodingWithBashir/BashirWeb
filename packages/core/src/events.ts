/** Typed payloads for every event BashirWeb emits. */
export interface BashirWebEventMap {
  'browser:launched': { browserId: string; engine: string; version: string };
  'browser:closed': { browserId: string; engine: string };
  'page:created': { pageId: string; contextId: string; url: string };
  'page:closed': { pageId: string };
  'navigation:started': { pageId: string; url: string };
  'navigation:completed': { pageId: string; url: string; status: number | null; redirects: string[]; duration: number };
  'navigation:failed': { pageId: string; url: string; error: string };
  'element:found': { pageId: string; query: string; ref: string; role: string; name: string; score: number };
  'element:clicked': { pageId: string; target: string };
  'element:filled': { pageId: string; target: string };
  'interaction:failed': { pageId: string; action: string; target: string; error: string };
  'locator:recovered': { pageId: string; target: string; confidence: number; strategy: string };
  'network:request': { pageId: string; requestId: string; url: string; method: string; resourceType: string };
  'network:response': { pageId: string; requestId: string; url: string; status: number; duration: number };
  'network:blocked': { pageId: string; url: string; reason: string };
  'network:websocket': { pageId: string; url: string };
  'download:started': { pageId: string; url: string; suggestedFilename: string };
  'download:completed': { pageId: string; url: string; path: string | null; size: number | null };
  'artifact:created': { kind: string; id: string };
  'artifact:deleted': { id: string; reason: 'manual' | 'age' | 'quota' };
  'workflow:started': { workflowId: string; runId: string; name: string };
  'workflow:completed': { workflowId: string; runId: string; duration: number };
  'workflow:failed': { workflowId: string; runId: string; error: string };
  'session:created': { sessionId: string };
  'session:expired': { sessionId: string };
  'session:destroyed': { sessionId: string };
  'crawler:started': { crawlId: string; seeds: string[] };
  'crawler:progress': { crawlId: string; visited: number; queued: number; failed: number };
  'crawler:completed': { crawlId: string; visited: number; failed: number; duration: number };
}

export type EventName = keyof BashirWebEventMap;
export type EventListener<K extends EventName> = (payload: BashirWebEventMap[K]) => void;
export type AnyEventListener = <K extends EventName>(event: K, payload: BashirWebEventMap[K]) => void;

/**
 * Small, typed, synchronous event bus.
 * Listener errors are isolated and reported through `onListenerError` instead of being swallowed.
 */
export class EventBus {
  private readonly listeners = new Map<EventName, Set<EventListener<EventName>>>();
  private readonly anyListeners = new Set<AnyEventListener>();
  private readonly maxListeners: number;
  private readonly onListenerError: (error: unknown, event: EventName) => void;

  constructor(options: { maxListeners?: number; onListenerError?: (error: unknown, event: EventName) => void } = {}) {
    this.maxListeners = options.maxListeners ?? 100;
    this.onListenerError =
      options.onListenerError ??
      ((error, event) => {
        process.emitWarning(`BashirWeb event listener for "${event}" threw: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  /** Subscribes to an event. Returns an unsubscribe function. */
  on<K extends EventName>(event: K, listener: EventListener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    if (set.size >= this.maxListeners) {
      throw new RangeError(`Too many listeners for "${event}" (max ${this.maxListeners}). This usually indicates a listener leak.`);
    }
    set.add(listener as EventListener<EventName>);
    return () => this.off(event, listener);
  }

  /** Subscribes to an event for a single emission. */
  once<K extends EventName>(event: K, listener: EventListener<K>): () => void {
    const off = this.on(event, (payload) => {
      off();
      listener(payload);
    });
    return off;
  }

  /** Unsubscribes a listener. */
  off<K extends EventName>(event: K, listener: EventListener<K>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(listener as EventListener<EventName>);
    if (set.size === 0) this.listeners.delete(event);
  }

  /** Subscribes to every event. Returns an unsubscribe function. */
  onAny(listener: AnyEventListener): () => void {
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  }

  /** Waits for the next emission of an event, optionally filtered. */
  waitFor<K extends EventName>(
    event: K,
    options: { timeout?: number; filter?: (payload: BashirWebEventMap[K]) => boolean; signal?: AbortSignal } = {},
  ): Promise<BashirWebEventMap[K]> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        off();
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };
      const off = this.on(event, (payload) => {
        if (options.filter && !options.filter(payload)) return;
        cleanup();
        resolve(payload);
      });
      const timer = options.timeout
        ? setTimeout(() => {
            cleanup();
            reject(new Error(`Timed out after ${options.timeout}ms waiting for "${event}"`));
          }, options.timeout)
        : undefined;
      const onAbort = () => {
        cleanup();
        reject(new Error(`Aborted while waiting for "${event}"`));
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  emit<K extends EventName>(event: K, payload: BashirWebEventMap[K]): void {
    const set = this.listeners.get(event);
    if (set) {
      for (const listener of [...set]) {
        try {
          listener(payload);
        } catch (error) {
          this.onListenerError(error, event);
        }
      }
    }
    for (const listener of [...this.anyListeners]) {
      try {
        listener(event, payload);
      } catch (error) {
        this.onListenerError(error, event);
      }
    }
  }

  listenerCount(event?: EventName): number {
    if (event) return this.listeners.get(event)?.size ?? 0;
    let total = this.anyListeners.size;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  /** Removes every listener. */
  clear(): void {
    this.listeners.clear();
    this.anyListeners.clear();
  }
}
