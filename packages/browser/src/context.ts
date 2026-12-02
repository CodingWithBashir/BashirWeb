import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { SessionError, createId } from '@bashirweb/core';
import type { BrowserContextAdapter, Cookie, PageAdapter, StorageState } from './adapter/types.js';
import type { BashirBrowser } from './browser.js';
import { BashirPage } from './page.js';
import type { BrowserServices } from './types.js';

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

  constructor(
    readonly adapter: BrowserContextAdapter,
    readonly browser: BashirBrowser,
    readonly services: BrowserServices,
  ) {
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
    for (const p of this.pages()) await p.close().catch(() => undefined);
    await this.adapter.close().catch(() => undefined);
    this.browser.forgetContext(this);
  }
}
