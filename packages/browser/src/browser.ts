import { BrowserConnectionError, RuntimeError, createId } from '@bashirweb/core';
import type { BrowserAdapter, ContextOptions, EngineName, StorageState } from './adapter/types.js';
import { BashirContext } from './context.js';
import type { BashirPage } from './page.js';
import type { BrowserServices } from './types.js';

export interface NewContextOptions extends Omit<ContextOptions, 'storageState'> {
  /** Restore cookies/localStorage from a previous `storageState()` (or a file path). */
  storageState?: StorageState;
}

/** A launched (or connected) browser process. */
export class BashirBrowser {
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
    adapter.onDisconnected(() => {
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
    const opts: ContextOptions = {
      viewport: cfg.viewport,
      deviceScaleFactor: cfg.deviceScaleFactor,
      acceptDownloads: this.services.config.security.downloads.enabled,
      ...options,
    };
    if (cfg.userAgent && !opts.userAgent) opts.userAgent = cfg.userAgent;
    if (cfg.locale && !opts.locale) opts.locale = cfg.locale;
    const adapter = await this.adapter.newContext(opts);
    const ctx = new BashirContext(adapter, this, this.services);
    this.contextSet.add(ctx);
    return ctx;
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
