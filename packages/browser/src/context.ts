import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SessionError, ValidationError, createId, redactUrl } from '@dream_engine/core';
import type {
  BrowserContextAdapter,
  Cookie,
  CookieFilter,
  CookieInput,
  Geolocation,
  HttpCredentials,
  CredentialsAdapter,
  HarReplayOptions,
  HarStartOptions,
  PageAdapter,
  StorageState,
  StorageStateOptions,
  TracingStartOptions,
} from './adapter/types.js';
import { parseSetCookie, type ApiRequest } from './api-request.js';
import type { BashirBrowser } from './browser.js';
import { TypedEmitter } from './events.js';
import { confineOutput, noteArtifact } from './artifacts.js';
import { assertCodeExecution } from './code-execution.js';
import { MockRegistry, type MockFetcher, type MockHandler, type MockResponse, type UrlMatch } from './network.js';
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

/** Events of `context.on()`. */
export interface ContextEvents {
  page: BashirPage;
  close: undefined;
  serviceworker: { url: string };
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
    const { path: requested, ...rest } = options;
    const path = requested ? confineOutput(this.ctx.services, requested) : undefined;
    await this.ctx.adapter.tracing.start({ screenshots: true, snapshots: true, ...rest });
    this.active = { path };
  }

  /** Stops tracing and writes the trace zip. Returns its path. */
  async stop(options: { path?: string } = {}): Promise<string> {
    if (!this.active) throw new ValidationError('Tracing is not running');
    const out = options.path
      ? confineOutput(this.ctx.services, options.path)
      : (this.active.path ?? join(artifactsDir(this.ctx.services, 'traces'), `${createId('trace')}.zip`));
    mkdirSync(dirname(out), { recursive: true });
    this.active = null;
    await this.ctx.adapter.tracing.stop(out);
    noteArtifact(this.ctx.services, 'traces', out);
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
    const out = options.path
      ? confineOutput(this.ctx.services, options.path)
      : join(artifactsDir(this.ctx.services, 'traces'), `${createId('trace')}-${++this.chunk}.zip`);
    mkdirSync(dirname(out), { recursive: true });
    await this.ctx.adapter.tracing.stopChunk(out);
    noteArtifact(this.ctx.services, 'traces', out);
    return out;
  }

  /** Groups subsequent actions under a label in the trace viewer. */
  async group(name: string): Promise<void> {
    return this.ctx.adapter.tracing.group(name);
  }

  async groupEnd(): Promise<void> {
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
    const out = path
      ? confineOutput(this.ctx.services, path)
      : join(artifactsDir(this.ctx.services, 'har'), `${createId('har')}.${rest.content === 'attach' ? 'zip' : 'har'}`);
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
    noteArtifact(this.ctx.services, 'har', out);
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
  private readonly emitter: TypedEmitter<ContextEvents>;
  private apiRequest: Promise<ApiRequest> | null = null;
  private readonly disposers: Array<() => void> = [];
  private readonly mocks = new MockRegistry(async () => {
    await Promise.all(this.pages().map((p) => p.network.syncRouting()));
  });

  constructor(
    readonly adapter: BrowserContextAdapter,
    readonly browser: BashirBrowser,
    readonly services: BrowserServices,
  ) {
    this.emitter = new TypedEmitter<ContextEvents>(
      (event) => {
        if (event === 'serviceworker') this.disposers.push(adapter.onServiceWorker((w) => void this.emitter.emit('serviceworker', { url: redactUrl(w.url) })));
      },
      (event, error) => this.services.logger.warn('context event listener failed', { event: String(event), error: (error as Error)?.message }),
    );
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
    const page = this.wrapExistingPage(adapter);
    // Context mocks must be active before the caller navigates.
    if (this.mocks.size) await page.network.syncRouting();
    return page;
  }

  /** @internal Wraps a page created outside newPage (popups). */
  wrapExistingPage(adapter: PageAdapter): BashirPage {
    const existing = this.pageMap.get(adapter);
    if (existing) return existing;
    const page = new BashirPage(adapter, this, this.services);
    page.network.setFetcher(this.mockFetcher);
    void page.network
      .inheritMocks(this.mocks)
      .catch((error: unknown) => this.services.logger.warn('could not install context mocks on page', { error: (error as Error).message }));
    this.pageMap.set(adapter, page);
    this.services.events.emit('page:created', { pageId: page.id, contextId: this.id, url: adapter.url() });
    void this.emitter.emit('page', page);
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

  /** Running service workers (URLs redacted). Chromium only; other engines return an empty list. */
  serviceWorkers(): Array<{ url: string }> {
    return this.adapter.serviceWorkers().map((w) => ({ url: redactUrl(w.url) }));
  }

  /**
   * Virtual WebAuthn authenticator (Playwright's `context.credentials`): `install()` before pages
   * call `navigator.credentials`, then seed passkeys with `create(rpId)` or read them with `get()`.
   * Returned credentials include the private key: store them like passwords. Local API only.
   */
  get credentials(): CredentialsAdapter {
    const c = () => {
      this.assertActive();
      return this.adapter.credentials;
    };
    const rp = (rpId: unknown): string => {
      if (typeof rpId !== 'string' || !/^[a-z0-9.-]+$/i.test(rpId)) throw new ValidationError('rpId must be a host name such as example.com');
      return rpId;
    };
    return {
      install: async () => c().install(),
      create: async (rpId, options) => c().create(rp(rpId), options),
      get: async (filter) => c().get(filter),
      delete: async (id) => {
        if (typeof id !== 'string' || !id) throw new ValidationError('credential id must be a non-empty string');
        return c().delete(id);
      },
    };
  }

  /**
   * Answers matching requests of every page in this context (Playwright's `context.route`). Page
   * mocks take precedence; the network policy and block rules still run first. Returns a remover.
   */
  async mock(match: UrlMatch, handler: MockHandler | MockResponse, options: { times?: number } = {}): Promise<() => Promise<void>> {
    this.assertActive();
    return this.mocks.add(match, handler, options);
  }

  /** Removes context mocks for `match` (optionally only those registered with `handler`). */
  async unmock(match: UrlMatch, handler?: MockHandler | MockResponse): Promise<number> {
    return this.mocks.remove(match, handler);
  }

  async clearMocks(): Promise<void> {
    await this.mocks.clear();
  }

  get mockCount(): number {
    return this.mocks.size;
  }

  private readonly mockFetcher: MockFetcher = async (request, options) => {
    const api = await this.request();
    const drop = new Set(['cookie', 'host', 'content-length', 'connection', 'accept-encoding']);
    const headers = Object.fromEntries(Object.entries(options.headers ?? request.headers).filter(([k]) => !k.startsWith(':') && !drop.has(k.toLowerCase())));
    const init: Parameters<ApiRequest['fetch']>[1] = { method: options.method ?? request.method, headers };
    const body = options.postData ?? request.postData;
    if (body !== null && body !== undefined && body !== '') init.data = body;
    if (options.maxRedirects !== undefined) init.maxRedirects = options.maxRedirects;
    if (options.timeout !== undefined) init.timeout = options.timeout;
    const res = await api.fetch(options.url ?? request.url, init);
    return {
      url: res.url,
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
      body: res.body,
      text: () => res.text(),
      json: <T>() => res.json<T>(),
    };
  };

  /** Subscribes to `page` (a new tab, including popups), `serviceworker` or `close`. Returns an unsubscribe function. */
  on<K extends keyof ContextEvents>(event: K, listener: (payload: ContextEvents[K]) => unknown): () => void {
    return this.emitter.on(event, listener);
  }

  /** Resolves with the next matching event (e.g. a popup opened by any page). */
  async waitForEvent<K extends keyof ContextEvents>(
    event: K,
    options: { predicate?: (payload: ContextEvents[K]) => boolean | Promise<boolean>; timeout?: number } = {},
  ): Promise<ContextEvents[K]> {
    return this.emitter.waitFor(event, {
      timeout: options.timeout ?? this.services.config.browser.timeout,
      ...(options.predicate ? { predicate: options.predicate } : {}),
    });
  }

  /**
   * An API client that shares this context's cookies (Playwright's `context.request`): cookies set
   * by pages are sent, and cookies set by API responses become visible to pages. Every request and
   * redirect hop is checked against the network policy and goes through the egress proxy.
   */
  async request(): Promise<ApiRequest> {
    try {
      this.assertActive();
    } catch (error) {
      return Promise.reject(error);
    }
    if (!this.apiRequest) {
      const create = this.services.createApiRequest;
      if (!create) return Promise.reject(new ValidationError('API requests need a BrowserManager-created context'));
      const opts: Parameters<typeof create>[0] = {
        jar: {
          header: async (url) => {
            const list = await this.adapter.cookies([url]);
            return list.length ? list.map((c) => `${c.name}=${c.value}`).join('; ') : null;
          },
          store: async (url, lines) => {
            for (const line of lines) {
              const parsed = parseSetCookie(line, url);
              if (!parsed) {
                this.services.logger.debug('rejected Set-Cookie from API response', { url: redactUrl(url) });
                continue;
              }
              if (parsed.kind === 'delete') await this.adapter.clearCookies({ name: parsed.name, domain: parsed.domain, path: parsed.path });
              else await this.adapter.addCookies([parsed.cookie]);
            }
          },
        },
      };
      if (this.services.config.browser.userAgent) opts.userAgent = this.services.config.browser.userAgent;
      this.apiRequest = create(opts);
      this.apiRequest.catch(() => (this.apiRequest = null));
    }
    return this.apiRequest;
  }

  async cookies(urls?: string | string[]): Promise<Cookie[]> {
    return this.adapter.cookies(urls === undefined ? undefined : Array.isArray(urls) ? urls : [urls]);
  }

  async addCookies(cookies: CookieInput[]): Promise<void> {
    this.assertActive();
    return this.adapter.addCookies(cookies);
  }

  /** Removes all cookies, or only those matching `filter` (name, domain, path; strings or RegExps). */
  async clearCookies(filter?: CookieFilter): Promise<void> {
    return this.adapter.clearCookies(filter);
  }

  /**
   * Sets (or with null, clears) HTTP Basic credentials for the context. Set `origin` so the
   * credentials are only sent to that origin.
   */
  async setHTTPCredentials(credentials: HttpCredentials | null): Promise<void> {
    this.assertActive();
    if (credentials && (typeof credentials.username !== 'string' || typeof credentials.password !== 'string'))
      throw new ValidationError('HTTP credentials need string username and password');
    if (credentials?.origin) {
      try {
        if (new URL(credentials.origin).origin !== credentials.origin) throw new Error('not an origin');
      } catch {
        throw new ValidationError('credentials.origin must be an origin such as https://example.com');
      }
    }
    return this.adapter.setHTTPCredentials(credentials);
  }

  /** Cookies and localStorage for persistence (authentication state). Treat as a secret. */
  /** Cookies and localStorage (plus IndexedDB with `{ indexedDB: true }`). Treat as secrets. */
  async storageState(options: StorageStateOptions = {}): Promise<StorageState> {
    return this.adapter.storageState(options);
  }

  /** Writes storage state to a file readable only by the current user (mode 0600). */
  async saveStorageState(path: string, options: { indexedDB?: boolean } = {}): Promise<void> {
    path = confineOutput(this.services, path);
    const state = await this.adapter.storageState(options);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify(state), { mode: 0o600 });
    chmodSync(path, 0o600);
    noteArtifact(this.services, 'storage', path);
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

  async clearPermissions(): Promise<void> {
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
    assertCodeExecution(this.services, 'context.addInitScript');
    return this.adapter.addInitScript(scriptSource(script as (arg: never) => unknown, arg));
  }

  /** Exposes a Node.js function as `window[name]` in every page of the context. */
  async exposeFunction(name: string, fn: (...args: never[]) => unknown): Promise<void> {
    this.assertActive();
    assertCodeExecution(this.services, 'context.exposeFunction');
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
    // update: true writes the HAR when the context closes.
    return this.adapter.routeFromHAR(options.update ? confineOutput(this.services, path) : path, options);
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
    for (const d of this.disposers.splice(0)) d();
    if (this.apiRequest) await this.apiRequest.then((r) => r.dispose()).catch(() => undefined);
    void this.emitter.emit('close', undefined).finally(() => this.emitter.clear());
    if (this.har.isRecording) await this.har.stop().catch(() => undefined);
    if (this.tracing.isRecording) await this.tracing.discard().catch(() => undefined);
    for (const p of this.pages()) await p.close().catch(() => undefined);
    await this.adapter.close().catch(() => undefined);
    this.browser.forgetContext(this);
  }
}
