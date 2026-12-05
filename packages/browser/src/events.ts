import { TimeoutError, ValidationError } from '@dream_engine/core';
import type { ConsoleMessage, RequestFailedEvent, RequestInfo, ResponseEvent } from './adapter/types.js';

/** A dialog delivered to `page.on('dialog')` listeners, who must accept or dismiss it. */
export interface DialogEvent {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  defaultValue: string;
  accept(promptText?: string): Promise<void>;
  dismiss(): Promise<void>;
  /** True once a listener accepted or dismissed it. */
  readonly handled: boolean;
}

/**
 * Minimal typed event emitter used by pages, contexts and browsers. Listener errors are caught
 * and reported through `onError` so one faulty listener cannot break automation.
 */
export class TypedEmitter<E extends object> {
  private readonly listeners = new Map<keyof E, Set<(payload: never) => unknown>>();

  constructor(
    private readonly onFirstListener: (event: keyof E) => void = () => undefined,
    private readonly onError: (event: keyof E, error: unknown) => void = () => undefined,
  ) {}

  /** Subscribes; returns a function that unsubscribes. */
  on<K extends keyof E>(event: K, listener: (payload: E[K]) => unknown): () => void {
    if (typeof listener !== 'function') throw new ValidationError('listener must be a function');
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
      this.onFirstListener(event);
    }
    set.add(listener as (payload: never) => unknown);
    return () => this.off(event, listener);
  }

  once<K extends keyof E>(event: K, listener: (payload: E[K]) => unknown): () => void {
    const off = this.on(event, (payload) => {
      off();
      return listener(payload);
    });
    return off;
  }

  off<K extends keyof E>(event: K, listener: (payload: E[K]) => unknown): void {
    this.listeners.get(event)?.delete(listener as (payload: never) => unknown);
  }

  listenerCount(event: keyof E): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  /** Calls every listener; resolves when async listeners settle. */
  async emit<K extends keyof E>(event: K, payload: E[K]): Promise<void> {
    const set = this.listeners.get(event);
    if (!set?.size) return;
    await Promise.all(
      [...set].map(async (fn) => {
        try {
          await (fn as (p: E[K]) => unknown)(payload);
        } catch (error) {
          this.onError(event, error);
        }
      }),
    );
  }

  /** Resolves with the next event that satisfies `predicate`, or rejects with `TimeoutError`. */
  waitFor<K extends keyof E>(
    event: K,
    options: { predicate?: (payload: E[K]) => boolean | Promise<boolean>; timeout: number; signal?: AbortSignal },
  ): Promise<E[K]> {
    return new Promise<E[K]>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new TimeoutError(`Timed out after ${options.timeout}ms waiting for event "${String(event)}"`, { details: { event: String(event) } }));
      }, options.timeout);
      const off = this.on(event, async (payload) => {
        try {
          if (options.predicate && !(await options.predicate(payload))) return;
        } catch (error) {
          clearTimeout(timer);
          off();
          reject(error);
          return;
        }
        clearTimeout(timer);
        off();
        resolve(payload);
      });
      options.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          off();
          reject(options.signal?.reason);
        },
        { once: true },
      );
    });
  }

  clear(): void {
    this.listeners.clear();
  }
}

/** Events of `page.on()`. Frame, page and download payloads are BashirWeb objects. */
export interface PageEventMap<Page, Frame, Download> {
  request: RequestInfo;
  response: ResponseEvent;
  requestfailed: RequestFailedEvent;
  requestfinished: { requestId: string; url: string };
  console: ConsoleMessage;
  pageerror: { message: string };
  dialog: DialogEvent;
  download: Download;
  popup: Page;
  framenavigated: Frame;
  frameattached: Frame;
  framedetached: Frame;
  load: undefined;
  domcontentloaded: undefined;
  close: undefined;
  crash: undefined;
  websocket: { url: string };
  worker: { url: string };
}
