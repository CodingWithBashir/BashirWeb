import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SessionError, ValidationError, createId } from '@bashirweb/core';
import type {
  BrowserContextAdapter,
  Cookie,
  Geolocation,
  HarReplayOptions,
  HarStartOptions,
  PageAdapter,
  StorageState,
  TracingStartOptions,
} from './adapter/types.js';
import type { BashirBrowser } from './browser.js';
import { BashirPage } from './page.js';
import type { BrowserServices } from './types.js';

/** Serialises a function (or passes a script string through) for init scripts. */
export function scriptSource(script: string | ((arg: never) => unknown), arg?: unknown): string {
  if (typeof script === 'string') return script;
  if (typeof script !== 'function') throw new ValidationError('script must be a string or a function');
  return `(${script.toString()})(${arg === undefined ? '' : JSON.stringify(arg)});`;
}

/** Default output directory for traces, HAR files, videos and PDFs. */
export function artifactsDir(services: BrowserServices, kind: 'traces' | 'har' | 'videos' | 'pdf' | 'coverage'): string {
  const dir = join(services.config.runtime.dataDir, 'artifacts', kind);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export interface TracingOptions extends TracingStartOptions {
  /** Default output path for `stop()`; otherwise a file under `<dataDir>/artifacts/traces`. */
  path?: string;
}

/**
 * Playwright trace recording (open the zip with `npx playwright show-trace`). Traces contain page
 * content, screenshots and network bodies: treat them as sensitive.
 */
export class ContextTracing {
  private active: { path: string | undefined } | null = null;
  private chunk = 0;
  constructor(private readonly ctx: BashirContext) {}

  get isRecording(): boolean {
    return this.active !== null;
  }

  async start(options: TracingOptions = {}): Promise<void> {
    if (this.active) throw new ValidationError('Tracing is already running in this context');
    const { path, ...rest } = options;
    await this.ctx.adapter.tracing.start({ screenshots: true, snapshots: true, ...rest });
    this.active = { path };
  }

  /** Stops tracing and writes the trace zip. Returns its path. */
  async stop(options: { path?: string } = {}): Promise<string> {
    if (!this.active) throw new ValidationError('Tracing is not running');
    const out = options.path ?? this.active.path ?? join(artifactsDir(this.ctx.services, 'traces'), `${createId('trace')}.zip`);
    mkdirSync(dirname(out), { recursive: true });
    this.active = null;
    await this.ctx.adapter.tracing.stop(out);
    return out;
  }

  /** Stops without saving. */
  async discard(): Promise<void> {
    if (!this.active) return;
    this.active = null;
    await this.ctx.adapter.tracing.stop();
  }

  /** Starts a new chunk within a running trace (one zip per chunk). */
  async startChunk(options: { name?: string; title?: string } = {}): Promise<void> {
    if (!this.active) throw new ValidationError('Start tracing before starting a chunk');
    await this.ctx.adapter.tracing.startChunk(options);
  }

  async stopChunk(options: { path?: string } = {}): Promise<string> {
    if (!this.active) throw new ValidationError('Tracing is not running');
    const out = options.path ?? join(artifactsDir(this.ctx.services, 'traces'), `${createId('trace')}-${++this.chunk}.zip`);
    mkdirSync(dirname(out), { recursive: true });
    await this.ctx.adapter.tracing.stopChunk(out);
    return out;
  }

  /** Groups subsequent actions under a label in the trace viewer. */
  group(name: string): Promise<void> {
    return this.ctx.adapter.tracing.group(name);
  }

  groupEnd(): Promise<void> {
    return this.ctx.adapter.tracing.groupEnd();
  }
}

/** HAR recording for a context. HAR files include headers and bodies: treat them as sensitive. */
export class ContextHar {
  private recording: string | null = null;
  constructor(private readonly ctx: BashirContext) {}

  get isRecording(): boolean {
    return this.recording !== null;
  }

  async start(options: HarStartOptions & { path?: string } = {}): Promise<string> {
    if (this.recording) throw new ValidationError('HAR recording is already running in this context');
    const { path, ...rest } = options;
    const out = path ?? join(artifactsDir(this.ctx.services, 'har'), `${createId('har')}.${rest.content === 'attach' ? 'zip' : 'har'}`);
    mkdirSync(dirname(out), { recursive: true });
    await this.ctx.adapter.tracing.startHar(out, rest);
    this.recording = out;
    return out;
  }

  /** Stops recording and writes the HAR file. Returns its path. */
  async stop(): Promise<string> {
    if (!this.recording) throw new ValidationError('HAR recording is not running');
    const out = this.recording;
    this.recording = null;
    await this.ctx.adapter.tracing.stopHar();
    return out;
  }
}

/**
 * An isolated browser context (separate cookies, storage and cache). Tabs opened in the same
 * context share state; different contexts never do.
 */
export class BashirContext {
  readonly id = createId('ctx');
  private readonly pageMap = new Map<PageAdapter, BashirPage>();
  private paused = false;
  private closed = false;
  private readonly offPage: () => void;
  readonly tracing: ContextTracing;
  readonly har: ContextHar;

  constructor(
    readonly adapter: BrowserContextAdapter,
    readonly browser: BashirBrowser,
    readonly services: BrowserServices,
  ) {
    this.tracing = new ContextTracing(this);
    this.har = new ContextHar(this);
    // Pages opened by the site (window.open, target=_blank) are wrapped automatically.
    this.offPage = adapter.onPage((p) => {
      if (!this.pageMap.has(p)) this.wrapExistingPage(p);
    });
  }

  /** Opens a new tab in this context. */
  async newPage(): Promise<BashirPage> {
    this.assertActive();
    const adapter = await this.adapter.newPage();
    return this.wrapExistingPage(adapter);
  }

  /** @internal Wraps a page created outside newPage (popups). */
  wrapExistingPage(adapter: PageAdapter): BashirPage {
    const existing = this.pageMap.get(adapter);
    if (existing) return existing;
    const page = new BashirPage(adapter, this, this.services);
    this.pageMap.set(adapter, page);
    this.services.events.emit('page:created', { pageId: page.id, contextId: this.id, url: adapter.url() });
    return page;
  }

  /** @internal */
  forgetPage(page: BashirPage): void {
    for (const [k, v] of this.pageMap) if (v === page) this.pageMap.delete(k);
  }

  pages(): BashirPage[] {
    return [...this.pageMap.values()].filter((p) => !p.isClosed);
  }

  getPage(pageId: string): BashirPage | undefined {
    return this.pages().find((p) => p.id === pageId);
  }

  cookies(urls?: string[]): Promise<Cookie[]> {
    return this.adapter.cookies(urls);
  }

  addCookies(cookies: Array<Partial<Cookie> & { name: string; value: string; url?: string }>): Promise<void> {
    this.assertActive();
    return this.adapter.addCookies(cookies);
  }

  clearCookies(): Promise<void> {
    return this.adapter.clearCookies();
  }

  /** Cookies and localStorage for persistence (authentication state). Treat as a secret. */
  storageState(): Promise<StorageState> {
    return this.adapter.storageState();
  }

  /** Writes storage state to a file readable only by the current user (mode 0600). */
  async saveStorageState(path: string): Promise<void> {
    const state = await this.adapter.storageState();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify(state), { mode: 0o600 });
    chmodSync(path, 0o600);
  }

  /** Replaces cookies and localStorage with a saved state (object or file path). */
  async setStorageState(state: StorageState | string): Promise<void> {
    this.assertActive();
    const value = typeof state === 'string' ? (JSON.parse(readFileSync(state, 'utf8')) as StorageState) : state;
    if (!value || !Array.isArray(value.cookies) || !Array.isArray(value.origins))
      throw new ValidationError('Invalid storage state: expected { cookies, origins }');
    await this.adapter.setStorageState(value);
  }

  /** Grants browser permissions (e.g. "geolocation", "clipboard-read", "notifications"), optionally for one origin. */
  async grantPermissions(permissions: string[], options: { origin?: string } = {}): Promise<void> {
    this.assertActive();
    return this.adapter.grantPermissions(permissions, options.origin);
  }

  clearPermissions(): Promise<void> {
    return this.adapter.clearPermissions();
  }

  /** Emulates a location; also grant the "geolocation" permission for pages to read it. Null clears it. */
  async setGeolocation(geolocation: Geolocation | null): Promise<void> {
    this.assertActive();
    if (geolocation) {
      const { latitude, longitude, accuracy } = geolocation;
      if (!(latitude >= -90 && latitude <= 90) || !(longitude >= -180 && longitude <= 180))
        throw new ValidationError('latitude must be within [-90, 90] and longitude within [-180, 180]');
      if (accuracy !== undefined && !(accuracy >= 0)) throw new ValidationError('accuracy must be >= 0');
    }
    return this.adapter.setGeolocation(geolocation);
  }

  /** Emulates loss of network connectivity for every page in the context. */
  async setOffline(offline: boolean): Promise<void> {
    this.assertActive();
    return this.adapter.setOffline(offline);
  }

  /** Headers sent with every request from this context (merged with page-level headers). */
  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<void> {
    this.assertActive();
    for (const [k, v] of Object.entries(headers))
      if (typeof v !== 'string' || /[\r\n]/.test(k + v)) throw new ValidationError(`Invalid header ${JSON.stringify(k)}`);
    return this.adapter.setExtraHTTPHeaders(headers);
  }

  /** Runs a script in every page and frame of the context before any page script. */
  async addInitScript<A>(script: string | ((arg: A) => unknown), arg?: A): Promise<void> {
    this.assertActive();
    return this.adapter.addInitScript(scriptSource(script as (arg: never) => unknown, arg));
  }

  /** Exposes a Node.js function as `window[name]` in every page of the context. */
  async exposeFunction(name: string, fn: (...args: never[]) => unknown): Promise<void> {
    this.assertActive();
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new ValidationError('Function name must be a valid JavaScript identifier');
    return this.adapter.exposeFunction(name, fn as (...args: unknown[]) => unknown);
  }

  /**
   * Answers matching requests from a recorded HAR file. Requests missing from the HAR are aborted
   * (default) or, with `notFound: "fallback"`, sent to the network under the normal network policy.
   */
  async routeFromHAR(path: string, options: HarReplayOptions = {}): Promise<void> {
    this.assertActive();
    if (!options.update && !existsSync(path)) throw new ValidationError(`HAR file not found: ${path}`);
    return this.adapter.routeFromHAR(path, options);
  }

  /** Pauses the context: page operations throw SessionError until resumed. */
  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** @internal */
  assertActive(): void {
    if (this.closed) throw new SessionError('Browser context is closed', { details: { contextId: this.id } });
    if (this.paused) throw new SessionError('Session is paused; resume it before interacting', { details: { contextId: this.id } });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.offPage();
    if (this.har.isRecording) await this.har.stop().catch(() => undefined);
    if (this.tracing.isRecording) await this.tracing.discard().catch(() => undefined);
    for (const p of this.pages()) await p.close().catch(() => undefined);
    await this.adapter.close().catch(() => undefined);
    this.browser.forgetContext(this);
  }
}
