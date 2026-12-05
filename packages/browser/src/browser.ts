import { BrowserConnectionError, RuntimeError, createId } from '@dream_engine/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SecurityError, ValidationError } from '@dream_engine/core';
import type { BrowserAdapter, BrowserContextAdapter, ContextOptions, DeviceDescriptor, EngineName, StorageState } from './adapter/types.js';
import { artifactsDir } from './context.js';
import { confineOutput, noteArtifact } from './artifacts.js';
import { BashirContext } from './context.js';
import type { BashirPage } from './page.js';
import type { BrowserServices } from './types.js';
import { TypedEmitter } from './events.js';

export interface NewContextOptions extends Omit<ContextOptions, 'storageState'> {
  /** Restore cookies/localStorage from a previous `storageState()` (or a file path). */
  storageState?: StorageState;
  /**
   * Emulate a device: a descriptor from `browsers.devices()` (or `device(name)`). Explicit options
   * such as `viewport` override the descriptor's values.
   */
  device?: DeviceDescriptor;
}

/** A launched (or connected) browser process. */
export class BashirBrowser {
  private readonly emitter: TypedEmitter<{ disconnected: undefined; context: BashirContext }>;
  readonly id = createId('browser');
  private readonly contextSet = new Set<BashirContext>();
  private defaultContext: BashirContext | null = null;
  private closed = false;

  constructor(
    readonly adapter: BrowserAdapter,
    readonly services: BrowserServices,
    private readonly onClose: (browser: BashirBrowser) => void,
    /** True when all traffic goes through the policy-enforcing egress proxy (launched browsers). */
    readonly proxied = false,
  ) {
    this.emitter = new TypedEmitter(undefined, (event, error) =>
      this.services.logger.warn('browser event listener failed', { event: String(event), error: (error as Error)?.message }),
    );
    adapter.onDisconnected(() => {
      void this.emitter.emit('disconnected', undefined);
      if (!this.closed) {
        this.closed = true;
        this.services.events.emit('browser:closed', { browserId: this.id, engine: this.engine });
        this.onClose(this);
      }
    });
  }

  get engine(): EngineName {
    return this.adapter.engine;
  }

  version(): string {
    return this.adapter.version();
  }

  isConnected(): boolean {
    return !this.closed && this.adapter.isConnected();
  }

  /** Creates an isolated context with its own cookies and storage. */
  async newContext(options: NewContextOptions = {}): Promise<BashirContext> {
    if (!this.isConnected()) throw new BrowserConnectionError('Browser is not connected');
    const max = this.services.config.browser.maxContexts;
    if (this.contextSet.size >= max) throw new RuntimeError(`Context limit reached (${max}). Close unused contexts or raise browser.maxContexts.`);
    const cfg = this.services.config.browser;
    const { device, ...rest } = options;
    const fromDevice: ContextOptions = {};
    if (device) {
      fromDevice.viewport = device.viewport;
      fromDevice.userAgent = device.userAgent;
      fromDevice.deviceScaleFactor = device.deviceScaleFactor;
      fromDevice.isMobile = device.isMobile;
      fromDevice.hasTouch = device.hasTouch;
      if (device.screen) fromDevice.screen = device.screen;
      if (device.isMobile && this.engine === 'firefox') throw new ValidationError(`Device "${device.name}" uses isMobile, which Firefox does not support`);
    }
    const opts: ContextOptions = {
      viewport: cfg.viewport,
      deviceScaleFactor: cfg.deviceScaleFactor,
      acceptDownloads: this.services.config.security.downloads.enabled,
      ...fromDevice,
      ...rest,
    };
    if (!this.proxied && this.services.policy) {
      // Requests a service worker serves bypass request interception, the only policy enforcement a
      // connected (non-proxied) browser has: service workers stay blocked there.
      if (opts.serviceWorkers === 'allow')
        throw new SecurityError('Service workers cannot be allowed on a connected browser: their requests would bypass the network policy');
      opts.serviceWorkers = 'block';
    }
    if (opts.recordVideo) {
      opts.recordVideo = { ...opts.recordVideo, dir: confineOutput(this.services, opts.recordVideo.dir) };
      mkdirSync(opts.recordVideo.dir, { recursive: true });
    }
    if (cfg.userAgent && !opts.userAgent) opts.userAgent = cfg.userAgent;
    if (cfg.locale && !opts.locale) opts.locale = cfg.locale;
    const adapter = await this.adapter.newContext(opts);
    const ctx = new BashirContext(adapter, this, this.services);
    this.contextSet.add(ctx);
    void this.emitter.emit('context', ctx);
    return ctx;
  }

  /** Subscribes to `disconnected` (crash, close or lost connection) or `context` (new context). */
  on<K extends 'disconnected' | 'context'>(event: K, listener: (payload: { disconnected: undefined; context: BashirContext }[K]) => unknown): () => void {
    return this.emitter.on(event, listener);
  }

  /** @internal Wraps the single context of a persistent-profile browser. */
  adoptContext(adapter: BrowserContextAdapter): BashirContext {
    const ctx = new BashirContext(adapter, this, this.services);
    this.contextSet.add(ctx);
    this.defaultContext = ctx;
    for (const p of adapter.pages()) ctx.wrapExistingPage(p);
    return ctx;
  }

  /** True when Chromium performance tracing (`startPerformanceTrace`) is available. */
  get supportsPerformanceTracing(): boolean {
    return this.adapter.performanceTracing !== null;
  }

  private perfTraceActive = false;

  /**
   * Starts Chromium performance tracing (Chrome DevTools "Performance" format), optionally focused
   * on one page. Open the output in chrome://tracing or the DevTools Performance panel.
   */
  async startPerformanceTrace(options: { page?: BashirPage; screenshots?: boolean; categories?: string[] } = {}): Promise<void> {
    const t = this.adapter.performanceTracing;
    if (!t) throw new ValidationError('Performance tracing is only available in Chromium');
    if (this.perfTraceActive) throw new ValidationError('A performance trace is already running');
    const o: { screenshots?: boolean; categories?: string[] } = {};
    if (options.screenshots !== undefined) o.screenshots = options.screenshots;
    if (options.categories) o.categories = options.categories;
    await t.start(options.page?.adapter ?? null, o);
    this.perfTraceActive = true;
  }

  /** Stops the performance trace and writes the JSON (default: under `<dataDir>/artifacts/traces`). */
  async stopPerformanceTrace(options: { path?: string } = {}): Promise<{ path: string; bytes: number }> {
    const t = this.adapter.performanceTracing;
    if (!t || !this.perfTraceActive) throw new ValidationError('No performance trace is running');
    this.perfTraceActive = false;
    const data = await t.stop();
    const out = options.path ? confineOutput(this.services, options.path) : join(artifactsDir(this.services, 'traces'), `${createId('perf')}.json`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, data);
    noteArtifact(this.services, 'traces', out);
    return { path: out, bytes: data.byteLength };
  }

  /** Opens a new tab in the browser's default context (tabs share cookies, like a normal browser window). */
  async newPage(options: { context?: BashirContext } = {}): Promise<BashirPage> {
    if (options.context) return options.context.newPage();
    if (!this.defaultContext || this.defaultContext.isClosed) this.defaultContext = await this.newContext();
    return this.defaultContext.newPage();
  }

  contexts(): BashirContext[] {
    return [...this.contextSet].filter((c) => !c.isClosed);
  }

  pages(): BashirPage[] {
    return this.contexts().flatMap((c) => c.pages());
  }

  /** @internal */
  forgetContext(ctx: BashirContext): void {
    this.contextSet.delete(ctx);
    if (this.defaultContext === ctx) this.defaultContext = null;
  }

  /** Closes every context and the browser process. */
  async close(): Promise<void> {
    if (this.closed) return;
    for (const c of this.contexts()) await c.close().catch(() => undefined);
    this.closed = true;
    await this.adapter.close().catch(() => undefined);
    this.services.events.emit('browser:closed', { browserId: this.id, engine: this.engine });
    this.onClose(this);
  }

  info(): { id: string; engine: EngineName; version: string; connected: boolean; contexts: number; pages: number } {
    return {
      id: this.id,
      engine: this.engine,
      version: this.isConnected() ? this.version() : 'disconnected',
      connected: this.isConnected(),
      contexts: this.contexts().length,
      pages: this.pages().length,
    };
  }
}
