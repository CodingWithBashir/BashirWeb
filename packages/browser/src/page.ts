import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  AmbiguousElementError,
  ElementNotFoundError,
  InteractionError,
  SessionError,
  TimeoutError,
  ValidationError,
  createId,
  redactUrl,
  toBashirWebError,
} from '@dream_engine/core';
import { extractDocument, type ExtractedDocument, type ExtractOptions } from '@dream_engine/extraction';
import { checkDownload, sanitizeFilename, validateUploadPath } from '@dream_engine/security';
import type {
  AriaSnapshotOptions,
  ClockAdapter,
  ConsoleMessage,
  CoverageAdapter,
  DialogAdapter,
  DownloadAdapter,
  FileChooserAdapter,
  FrameAdapter,
  WebStorageAdapter,
  HarReplayOptions,
  LocatorAdapter,
  MediaEmulation,
  MockWebSocketConnection,
  PageAdapter,
  PdfOptions,
  ScreencastFrame,
  Viewport,
} from './adapter/types.js';
import type { ApiRequest } from './api-request.js';
import { confineOutput, noteArtifact } from './artifacts.js';
import { assertCodeExecution } from './code-execution.js';
import { scriptSource, type BashirContext } from './context.js';
import { NavigationManager, type NavigationPolicy, type NavigationResult } from './navigation.js';
import { NetworkMonitor, urlMatches, type CapturedResponse, type UrlMatch } from './network.js';
import { scanDocument } from './smart/dom-scan.js';
import { fingerprintOf } from './smart/recovery.js';
import { SmartInteraction, type PageInspection } from './smart/smart.js';
import type { ActionResult, BrowserServices } from './types.js';
import { TypedEmitter, type DialogEvent, type PageEventMap } from './events.js';
import { BashirFrameLocator, BashirLocator, testIdSelector, type LocatorActionOptions, type LocatorFilterOptions, type LocatorHost } from './locator.js';
import { by, getTestIdAttribute, type AriaRole, type ByRoleOptions, type ByTextOptions } from './selectors.js';
import { VisualInspector, type ScreenshotResult } from './visual.js';

export interface InteractionOptions {
  timeout?: number;
  /** When the selector matches several elements, act on this index instead of failing. */
  index?: number;
  /** Attempt fingerprint-based recovery when the selector no longer matches (default: config.recovery.enabled). */
  recover?: boolean;
  force?: boolean;
  /**
   * Classify the resolved element (accessible name, text, submit value) and require approval when the
   * action looks consequential (purchase, deletion, publishing, ...), as smart actions always do.
   * Agent tools set this for selector- and ref-based actions.
   */
  guardConsequential?: boolean;
  /** @internal Set by `press`: the guard then classifies keyboard activation instead of a click. */
  activationKey?: string;
}

/** Event map of `BashirPage.on()`. */
export type PageEvents = PageEventMap<BashirPage, BashirFrame, DownloadRecord>;

const GUARDED_ACTIONS = new Set(['click', 'doubleClick', 'rightClick', 'tap', 'press', 'check', 'uncheck', 'dispatchEvent']);
/** Keys that activate the focused element or submit its form. */
const ACTIVATION_KEY = /(^|\+)(Enter|NumpadEnter| |Space)$/;
const isEnterKey = (key: string): boolean => /(^|\+)(Enter|NumpadEnter)$/.test(key);

/**
 * Runs in the page: describes what activating `el` (or the focused element) would do — its accessible
 * text and, for Enter inside a form, the form's submit controls. Self-contained (no closures).
 */
function describeActivation(first: Element | { enter: boolean }, second?: { enter: boolean }): string | null {
  // Called as locator.evaluate(fn, opts) → (element, opts), or page.evaluate(fn, opts) → (opts): focused element.
  const isElement = typeof Element !== 'undefined' && first instanceof Element;
  const enter = isElement ? second?.enter === true : (first as { enter: boolean }).enter === true;
  const el = (isElement ? first : document.activeElement) as (HTMLElement & { form?: HTMLFormElement | null }) | null;
  if (!el || el === document.body || el === document.documentElement) return null;
  const parts: string[] = [];
  const add = (e: Element): void => {
    const h = e as HTMLElement & { value?: string; type?: string; labels?: NodeListOf<HTMLLabelElement> | null };
    const labels = h.labels ? Array.from(h.labels, (l) => l.textContent ?? '').join(' ') : '';
    const value = h.type === 'submit' || h.type === 'button' ? (h.value ?? '') : '';
    parts.push(e.getAttribute('aria-label') ?? '', e.getAttribute('title') ?? '', labels, value);
    if (h.tagName === 'BUTTON' || h.tagName === 'A' || e.getAttribute('role') === 'button') parts.push((h.innerText || h.textContent || '').slice(0, 300));
  };
  add(el);
  const form = el.form ?? el.closest('form');
  if (enter && form && el.tagName !== 'TEXTAREA') {
    for (const b of Array.from(form.querySelectorAll('button:not([type=button]):not([type=reset]), input[type=submit], input[type=image]'))) add(b);
    parts.push(form.getAttribute('aria-label') ?? '', form.getAttribute('name') ?? '');
  }
  const text = parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return text || null;
}

export interface DialogRecord {
  type: DialogAdapter['type'];
  message: string;
  action: 'accepted' | 'dismissed';
  time: string;
}

export interface DownloadRecord {
  id: string;
  url: string;
  suggestedFilename: string;
  path: string | null;
  size: number | null;
  status: 'completed' | 'blocked' | 'failed';
  reason: string | null;
  time: string;
}

export interface PdfResult {
  buffer: Buffer;
  path: string | null;
  bytes: number;
  url: string;
}

/** Element state read without waiting (strict: several matches need `index`). */
export interface QueryOptions {
  index?: number;
}

export interface ScrollOptions {
  /** Scroll to an absolute position or the top/bottom of the page. */
  to?: 'top' | 'bottom' | { x?: number; y?: number };
  /** Scroll by a relative amount (CSS px). */
  by?: { x?: number; y?: number };
  /** Scroll an element into view. */
  selector?: string;
}

export interface WaitOptions {
  selector?: string;
  state?: 'attached' | 'detached' | 'visible' | 'hidden';
  text?: string;
  url?: string | RegExp;
  networkIdle?: boolean;
  loadState?: 'load' | 'domcontentloaded' | 'networkidle';
  /** Plain delay in ms. */
  time?: number;
  timeout?: number;
}

export type ExtractPageOptions = Omit<ExtractOptions, 'url'> & { format?: 'text' | 'markdown' | 'html' | 'json' | 'structured' };

function normalizeSelector(selector: string): string {
  if (typeof selector !== 'string' || !selector.trim()) throw new ValidationError('Selector must be a non-empty string');
  const s = selector.trim();
  return s.startsWith('//') || s.startsWith('(//') ? `xpath=${s}` : s;
}

/** A frame inside a page (main frame or iframe). */
export class BashirFrame {
  constructor(
    private readonly frame: FrameAdapter,
    private readonly timeout: number,
    private readonly host: LocatorHost = detachedHost(timeout),
    private readonly wrap?: (frame: FrameAdapter) => BashirFrame,
  ) {}
  get id(): string {
    return this.frame.id;
  }
  name(): string {
    return this.frame.name();
  }
  url(): string {
    return this.frame.url();
  }
  isMain(): boolean {
    return this.frame.isMain();
  }
  isDetached(): boolean {
    return this.frame.isDetached();
  }
  /** The parent frame (null for the main frame). */
  parentFrame(): BashirFrame | null {
    const p = this.frame.parent();
    return p ? this.make(p) : null;
  }
  /** Direct child frames. */
  childFrames(): BashirFrame[] {
    return this.frame.children().map((f) => this.make(f));
  }
  private make(f: FrameAdapter): BashirFrame {
    return this.wrap ? this.wrap(f) : new BashirFrame(f, this.timeout, this.host);
  }
  async title(): Promise<string> {
    return this.frame.title();
  }
  async content(): Promise<string> {
    return this.frame.content();
  }
  /** Locator scoped to this frame (see `BashirLocator`). */
  locator(selector: string, options: LocatorFilterOptions = {}): BashirLocator {
    const loc = new BashirLocator(this.frame, normalizeSelector(selector), this.host);
    return Object.keys(options).length ? loc.filter(options) : loc;
  }
  getByRole(role: AriaRole | (string & {}), options: ByRoleOptions = {}): BashirLocator {
    return this.locator(by.role(role, options));
  }
  getByText(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.text(text, options));
  }
  getByLabel(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.label(text, options));
  }
  getByPlaceholder(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.placeholder(text, options));
  }
  getByAltText(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.altText(text, options));
  }
  getByTitle(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.title(text, options));
  }
  getByTestId(id: string | RegExp): BashirLocator {
    return this.locator(testIdSelector(id, this.host.testIdAttribute()));
  }
  frameLocator(selector: string): BashirFrameLocator {
    return new BashirFrameLocator(this.frame, normalizeSelector(selector), this.host);
  }
  async click(selector: string, options: { timeout?: number; guardConsequential?: boolean } = {}): Promise<void> {
    await this.locator(selector).click({ ...options, timeout: options.timeout ?? this.timeout });
  }
  async fill(selector: string, value: string, options: { timeout?: number } = {}): Promise<void> {
    await this.locator(selector).fill(value, { timeout: options.timeout ?? this.timeout });
  }
  async textContent(selector: string): Promise<string | null> {
    return this.locator(selector).textContent({ timeout: this.timeout });
  }
  // Selector shorthands (Playwright's frame.<action>(selector)); all go through the strict, guarded BashirLocator.
  async dblclick(selector: string, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).dblclick(options);
  }
  async hover(selector: string, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).hover(options);
  }
  async tap(selector: string, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).tap(options);
  }
  async focus(selector: string, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).focus(options);
  }
  async press(selector: string, key: string, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).press(key, options);
  }
  async type(selector: string, text: string, options: LocatorActionOptions & { delay?: number } = {}): Promise<void> {
    await this.locator(selector).pressSequentially(text, options);
  }
  async check(selector: string, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).check(options);
  }
  async uncheck(selector: string, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).uncheck(options);
  }
  async setChecked(selector: string, checked: boolean, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).setChecked(checked, options);
  }
  async selectOption(selector: string, values: Parameters<BashirLocator['selectOption']>[0], options: LocatorActionOptions = {}): Promise<string[]> {
    return this.locator(selector).selectOption(values, options);
  }
  async setInputFiles(selector: string, files: string | string[], options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).setInputFiles(files, options);
  }
  async dispatchEvent(selector: string, type: string, eventInit: Record<string, unknown> = {}, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(selector).dispatchEvent(type, eventInit, options);
  }
  async dragAndDrop(source: string, target: string, options: LocatorActionOptions = {}): Promise<void> {
    await this.locator(source).dragTo(this.locator(target), options);
  }
  async getAttribute(selector: string, name: string, options: { timeout?: number } = {}): Promise<string | null> {
    return this.locator(selector).getAttribute(name, options);
  }
  async innerHTML(selector: string, options: { timeout?: number } = {}): Promise<string> {
    return this.locator(selector).innerHTML(options);
  }
  async innerText(selector: string, options: { timeout?: number } = {}): Promise<string> {
    return this.locator(selector).innerText(options);
  }
  async inputValue(selector: string, options: { timeout?: number } = {}): Promise<string> {
    return this.locator(selector).inputValue(options);
  }
  async isVisible(selector: string): Promise<boolean> {
    return this.locator(selector).isVisible();
  }
  async isHidden(selector: string): Promise<boolean> {
    return this.locator(selector).isHidden();
  }
  async isEnabled(selector: string, options: { timeout?: number } = {}): Promise<boolean> {
    return this.locator(selector).isEnabled(options);
  }
  async isDisabled(selector: string, options: { timeout?: number } = {}): Promise<boolean> {
    return this.locator(selector).isDisabled(options);
  }
  async isEditable(selector: string, options: { timeout?: number } = {}): Promise<boolean> {
    return this.locator(selector).isEditable(options);
  }
  async isChecked(selector: string, options: { timeout?: number } = {}): Promise<boolean> {
    return this.locator(selector).isChecked(options);
  }
  /** Waits for an element state (Playwright's `frame.waitForSelector`, without returning a handle). */
  async waitForSelector(selector: string, options: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number } = {}): Promise<void> {
    await this.locator(selector).waitFor(options);
  }
  async waitForTimeout(ms: number): Promise<void> {
    if (!Number.isFinite(ms) || ms < 0) throw new ValidationError('waitForTimeout needs a non-negative number of milliseconds');
    await new Promise((r) => setTimeout(r, ms));
  }
  /** Waits for the frame to reach a load state (default `load`). */
  async waitForLoadState(state: 'load' | 'domcontentloaded' | 'networkidle' = 'load', options: { timeout?: number } = {}): Promise<void> {
    return this.frame.waitForLoadState(state, { timeout: options.timeout ?? this.timeout });
  }
  /** Runs a function in the frame (local only, like `page.evaluate`). */
  async evaluate<R, A = undefined>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> {
    this.host.assertCodeExecution?.('frame.evaluate');
    return this.frame.evaluate(fn, arg as A);
  }
  async extract(options: ExtractPageOptions = {}): Promise<ExtractedDocument> {
    return extractDocument(await this.frame.content(), { ...options, url: this.frame.url() });
  }
}

/** Host for frames built without a page (keeps the two-argument constructor working). */
function detachedHost(timeout: number): LocatorHost {
  return {
    pageId: '',
    defaultTimeout: () => timeout,
    assertUsable: () => undefined,
    guard: () => Promise.reject(new ValidationError('guardConsequential needs a frame obtained from a page')),
    guardByDefault: () => false,
    emit: () => undefined,
    emitFailure: () => undefined,
    validateUploads: () => {
      throw new ValidationError('File uploads need a frame obtained from a page');
    },
    testIdAttribute: () => getTestIdAttribute(),
  };
}

/**
 * A browser tab. Provides navigation, content access, extraction, low-level and smart interaction,
 * visual inspection, network monitoring, dialogs, downloads and frames.
 */
export class BashirPage {
  readonly id = createId('page');
  readonly smart: SmartInteraction;
  readonly visual: VisualInspector;
  readonly network: NetworkMonitor;
  readonly navigation: NavigationManager;
  readonly dialogs: { history: DialogRecord[]; handleNext: (response: { accept: boolean; promptText?: string }) => void };
  readonly downloads: {
    list: () => DownloadRecord[];
    /** Copies a completed download to `path` (Playwright's `download.saveAs`). Returns the path. */
    saveAs: (id: string, path: string) => Promise<string>;
    /** Deletes a downloaded file from the downloads directory. */
    delete: (id: string) => Promise<void>;
  };
  private readonly consoleBuffer: ConsoleMessage[] = [];
  private readonly downloadRecords: DownloadRecord[] = [];
  private readonly pendingDownloads = new Set<Promise<DownloadRecord>>();
  private nextDialog: { accept: boolean; promptText?: string } | null = null;
  private readonly disposers: Array<() => void> = [];
  private closed = false;
  /** @internal Hooks that make `BashirLocator` actions behave like page actions. */
  readonly locatorHost: LocatorHost;
  private readonly emitter: TypedEmitter<PageEvents>;

  constructor(
    readonly adapter: PageAdapter,
    readonly context: BashirContext,
    readonly services: BrowserServices,
  ) {
    const cfg = services.config;
    adapter.setDefaultTimeout(cfg.browser.timeout);
    this.locatorHost = {
      pageId: this.id,
      defaultTimeout: () => this.services.config.browser.timeout,
      assertUsable: () => this.assertUsable(),
      guard: (action, selector, locator, activationKey) =>
        activationKey !== undefined ? this.guardActivation(action, locator, activationKey) : this.guardElement(action, selector, locator),
      guardByDefault: () => this.services.config.security.approval.guardSelectors === true,
      emit: (event, target) => this.services.events.emit(event, { pageId: this.id, target }),
      emitFailure: (action, target, error) => this.services.events.emit('interaction:failed', { pageId: this.id, action, target, error }),
      validateUploads: (files) => files.map((f) => validateUploadPath(f, this.services.config.security.uploads.allowedDirs)),
      assertCodeExecution: (api) => assertCodeExecution(this.services, api),
      // An explicit config value wins; otherwise follow the process-wide selectors.setTestIdAttribute().
      testIdAttribute: () =>
        this.services.config.browser.testIdAttribute !== 'data-testid' ? this.services.config.browser.testIdAttribute : getTestIdAttribute(),
    };
    this.emitter = new TypedEmitter<PageEvents>(
      (event) => this.subscribe(event),
      (event, error) => this.services.logger.warn('page event listener failed', { event: String(event), error: (error as Error)?.message }),
    );
    this.smart = new SmartInteraction(this);
    this.visual = new VisualInspector(adapter, {
      confine: (path) => confineOutput(services, path),
      note: (path) => noteArtifact(services, 'screenshots', path),
    });
    this.network = new NetworkMonitor(adapter, this.id, services.events);
    this.navigation = new NavigationManager(
      adapter,
      this.id,
      services.events,
      { timeout: cfg.browser.navigationTimeout, maxRedirects: cfg.network.maxRedirects },
      services.policy,
    );
    const dialogHistory: DialogRecord[] = [];
    this.dialogs = {
      history: dialogHistory,
      handleNext: (response) => {
        this.nextDialog = response;
      },
    };
    const findDownload = (id: string): { rec: DownloadRecord; path: string } => {
      const rec = this.downloadRecords.find((d) => d.id === id);
      if (!rec) throw new ValidationError(`Unknown download "${id}"`);
      if (rec.status !== 'completed' || !rec.path) throw new ValidationError(`Download "${id}" is ${rec.status === 'completed' ? 'deleted' : rec.status}`);
      return { rec, path: rec.path };
    };
    this.downloads = {
      list: () => this.downloadRecords.map((d) => ({ ...d })),
      saveAs: async (id, path) => {
        const { path: source } = findDownload(id);
        if (typeof path !== 'string' || !path) throw new ValidationError('saveAs needs a destination path');
        const out = confineOutput(this.services, path);
        mkdirSync(dirname(out), { recursive: true });
        copyFileSync(source, out);
        return out;
      },
      delete: async (id) => {
        const { rec, path } = findDownload(id);
        rmSync(path, { force: true });
        rec.path = null;
      },
    };
    this.disposers.push(
      adapter.on('dialog', (d) => void this.onDialog(d, dialogHistory)),
      adapter.on('download', (d) => {
        const p = this.onDownload(d);
        this.pendingDownloads.add(p);
        void p.finally(() => this.pendingDownloads.delete(p));
      }),
      adapter.on('console', (m) => {
        this.consoleBuffer.push(m);
        if (this.consoleBuffer.length > 500) this.consoleBuffer.shift();
      }),
      adapter.on('pageerror', (e) => {
        this.consoleBuffer.push({ type: 'pageerror', text: e.message, location: null });
        if (this.consoleBuffer.length > 500) this.consoleBuffer.shift();
      }),
      adapter.on('close', () => this.markClosed()),
    );
    // Browsers outside the egress proxy (connected ones) still get request-level policy enforcement.
    if (!context.browser.proxied && services.policy) void this.network.enforcePolicy(services.policy);
    if (cfg.network.blockResources.length) void this.network.block({ resourceTypes: cfg.network.blockResources, reason: 'blocked by network.blockResources' });
  }

  private async onDialog(d: DialogAdapter, history: DialogRecord[]): Promise<void> {
    if (this.emitter.listenerCount('dialog') > 0 && !this.nextDialog) {
      // Playwright semantics: with a listener attached, the listener decides.
      let decision: 'accepted' | 'dismissed' | null = null;
      const event: DialogEvent = {
        type: d.type,
        message: d.message,
        defaultValue: d.defaultValue,
        accept: async (promptText) => {
          if (decision) throw new ValidationError('Dialog was already handled');
          decision = 'accepted';
          await d.accept(promptText);
        },
        dismiss: async () => {
          if (decision) throw new ValidationError('Dialog was already handled');
          decision = 'dismissed';
          await d.dismiss();
        },
        get handled() {
          return decision !== null;
        },
      };
      await this.emitter.emit('dialog', event);
      // waitForEvent('dialog') callers handle the dialog after their promise resolves: give them a tick.
      if (!decision) await new Promise((r) => setTimeout(r, 50));
      if (!decision) {
        // No listener handled it: fall back to the safe default instead of hanging the page.
        decision = d.type === 'alert' || d.type === 'beforeunload' ? 'accepted' : 'dismissed';
        await (decision === 'accepted' ? d.accept() : d.dismiss()).catch(() => undefined);
      }
      history.push({ type: d.type, message: d.message.slice(0, 500), action: decision, time: new Date().toISOString() });
      if (history.length > 200) history.shift();
      return;
    }
    const override = this.nextDialog;
    this.nextDialog = null;
    // Safe defaults: acknowledge alerts, dismiss confirmations and prompts unless explicitly told otherwise.
    const accept = override ? override.accept : d.type === 'alert' || d.type === 'beforeunload';
    try {
      if (accept) await d.accept(override?.promptText);
      else await d.dismiss();
    } catch (error) {
      this.services.logger.debug('dialog handling failed', { error: (error as Error).message });
    }
    history.push({ type: d.type, message: d.message.slice(0, 500), action: accept ? 'accepted' : 'dismissed', time: new Date().toISOString() });
    if (history.length > 200) history.shift();
  }

  private async onDownload(d: DownloadAdapter): Promise<DownloadRecord> {
    const policy = this.services.config.security.downloads;
    const name = sanitizeFilename(d.suggestedFilename());
    const record: DownloadRecord = {
      id: createId('dl'),
      url: redactUrl(d.url()),
      suggestedFilename: name,
      path: null,
      size: null,
      status: 'completed',
      reason: null,
      time: new Date().toISOString(),
    };
    this.services.events.emit('download:started', { pageId: this.id, url: record.url, suggestedFilename: name });
    const pre = checkDownload(name, null, policy);
    if (!pre.allowed) {
      record.status = 'blocked';
      record.reason = pre.reason ?? 'blocked';
      await d.cancel().catch(() => undefined);
      await d.delete().catch(() => undefined);
    } else {
      try {
        mkdirSync(this.services.downloadsDir, { recursive: true });
        const path = join(this.services.downloadsDir, `${record.id}-${name}`);
        await d.saveAs(path);
        const size = statSync(path).size;
        const post = checkDownload(name, size, policy);
        if (!post.allowed) {
          rmSync(path, { force: true });
          record.status = 'blocked';
          record.reason = post.reason ?? 'blocked';
        } else {
          record.path = path;
          record.size = size;
          noteArtifact(this.services, 'downloads', path);
        }
      } catch (error) {
        record.status = 'failed';
        record.reason = (await d.failure().catch(() => null)) ?? (error as Error).message;
      }
    }
    this.downloadRecords.push(record);
    this.services.events.emit('download:completed', { pageId: this.id, url: record.url, path: record.path, size: record.size });
    void this.emitter.emit('download', { ...record });
    return record;
  }

  // ---------------------------------------------------------------- events

  /**
   * Subscribes to a page event (Playwright's `page.on`). Returns an unsubscribe function.
   * Frames, popups and downloads are delivered as BashirWeb objects. With a `dialog` listener the
   * listener must accept or dismiss; unhandled dialogs fall back to the safe default.
   */
  on<K extends keyof PageEvents>(event: K, listener: (payload: PageEvents[K]) => unknown): () => void {
    return this.emitter.on(event, listener);
  }
  once<K extends keyof PageEvents>(event: K, listener: (payload: PageEvents[K]) => unknown): () => void {
    return this.emitter.once(event, listener);
  }
  off<K extends keyof PageEvents>(event: K, listener: (payload: PageEvents[K]) => unknown): void {
    this.emitter.off(event, listener);
  }
  /** Resolves with the next matching event (Playwright's `page.waitForEvent`). */
  waitForEvent<K extends keyof PageEvents>(
    event: K,
    options: { predicate?: (payload: PageEvents[K]) => boolean | Promise<boolean>; timeout?: number } = {},
  ): Promise<PageEvents[K]> {
    this.assertUsable();
    return this.emitter.waitFor(event, {
      timeout: options.timeout ?? this.services.config.browser.timeout,
      ...(options.predicate ? { predicate: options.predicate } : {}),
    });
  }

  private subscribe(event: keyof PageEvents): void {
    const fire = <K extends keyof PageEvents>(name: K, payload: PageEvents[K]) => void this.emitter.emit(name, payload);
    const a = this.adapter;
    let off: (() => void) | null = null;
    switch (event) {
      case 'request':
      case 'response':
      case 'requestfailed':
      case 'requestfinished':
      case 'console':
      case 'pageerror':
        off = a.on(event, (p) => fire(event, p as never));
        break;
      case 'popup':
        off = a.on('popup', (p) => fire('popup', this.context.wrapExistingPage(p)));
        break;
      case 'framenavigated':
        off = a.on('framenavigated', (p) => {
          if (p.frame) fire('framenavigated', this.wrapFrame(p.frame));
        });
        break;
      case 'frameattached':
      case 'framedetached':
        off = a.on(event, (p) => fire(event, this.wrapFrame(p.frame)));
        break;
      case 'load':
      case 'domcontentloaded':
      case 'crash':
        off = a.on(event, () => fire(event, undefined));
        break;
      case 'websocket':
        off = a.on('websocket', (ws) => fire('websocket', { url: ws.url() }));
        break;
      case 'worker':
        off = a.on('worker', (w) => fire('worker', { url: w.url }));
        break;
      default:
        break; // dialog, download, close are emitted by the page itself
    }
    if (off) this.disposers.push(off);
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    void this.emitter.emit('close', undefined).finally(() => this.emitter.clear());
    for (const d of this.disposers.splice(0)) d();
    this.network.dispose();
    this.navigation.dispose();
    this.context.forgetPage(this);
    this.services.events.emit('page:closed', { pageId: this.id });
  }

  private assertUsable(): void {
    if (this.closed) throw new SessionError('Page is closed', { details: { pageId: this.id } });
    this.context.assertActive();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  // ---------------------------------------------------------------- navigation

  /** Navigates to a URL. Returns status, redirects, timing and download detection. */
  async goto(url: string, policy: NavigationPolicy = {}): Promise<NavigationResult> {
    this.assertUsable();
    return this.navigation.goto(url, policy);
  }

  url(): string {
    return this.adapter.url();
  }

  async title(): Promise<string> {
    return this.adapter.title();
  }

  /** Full HTML of the current document. */
  async content(): Promise<string> {
    return this.adapter.content();
  }

  /** Replaces the document with the given HTML (useful for tests and rendering local content). */
  async setContent(html: string, options: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<void> {
    this.assertUsable();
    await this.adapter.setContent(html, { waitUntil: options.waitUntil ?? 'load', timeout: this.services.config.browser.navigationTimeout });
  }

  async reload(policy: NavigationPolicy = {}): Promise<NavigationResult> {
    this.assertUsable();
    return this.navigation.reload(policy);
  }

  async back(policy: NavigationPolicy = {}): Promise<NavigationResult | null> {
    this.assertUsable();
    return this.navigation.back(policy);
  }

  async forward(policy: NavigationPolicy = {}): Promise<NavigationResult | null> {
    this.assertUsable();
    return this.navigation.forward(policy);
  }

  /** Closes the tab. */
  async close(): Promise<void> {
    if (this.closed) return;
    await this.adapter.close().catch(() => undefined);
    this.markClosed();
  }

  async bringToFront(): Promise<void> {
    await this.adapter.bringToFront();
  }

  // ---------------------------------------------------------------- content

  /** Captures a screenshot (viewport by default). */
  async screenshot(options: Parameters<VisualInspector['screenshot']>[0] = {}): Promise<ScreenshotResult> {
    this.assertUsable();
    return this.visual.screenshot(options);
  }

  /** Evaluates a function in the page. */
  async evaluate<R, A = undefined>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> {
    this.assertUsable();
    assertCodeExecution(this.services, 'page.evaluate');
    return this.adapter.evaluate(fn, arg as A);
  }

  extract(options: ExtractPageOptions & { format: 'text' | 'markdown' | 'html' }): Promise<string>;
  extract(options?: ExtractPageOptions & { format?: 'json' | 'structured' }): Promise<ExtractedDocument>;
  /** Extracts content from the rendered page (after JavaScript execution). */
  async extract(options: ExtractPageOptions = {}): Promise<string | ExtractedDocument> {
    this.assertUsable();
    const doc = extractDocument(await this.adapter.content(), { ...options, url: this.adapter.url() });
    switch (options.format) {
      case 'text':
        return doc.text;
      case 'markdown':
        return doc.markdown;
      case 'html':
        return doc.html;
      default:
        return doc;
    }
  }

  /** Structured summary of the page (interactive elements, headings, landmarks, forms). */
  async inspect(options: { limit?: number; includeHidden?: boolean } = {}): Promise<PageInspection> {
    this.assertUsable();
    return this.smart.inspect(options);
  }

  /** Recent console messages and page errors. */
  consoleMessages(limit = 100): ConsoleMessage[] {
    return this.consoleBuffer.slice(-limit);
  }

  /** Lists frames (main frame first). */
  frames(): BashirFrame[] {
    return this.adapter.frames().map((f) => this.wrapFrame(f));
  }

  /** @internal */
  wrapFrame(f: FrameAdapter): BashirFrame {
    return new BashirFrame(f, this.services.config.browser.timeout, this.locatorHost, (x) => this.wrapFrame(x));
  }

  /** Finds a frame by name, URL substring, or the selector of its <iframe> element. */
  async frame(match: string): Promise<BashirFrame> {
    const frames = this.adapter.frames();
    const byName = frames.find((f) => f.name() === match) ?? frames.find((f) => !f.isMain() && f.url().includes(match));
    if (byName) return this.wrapFrame(byName);
    // Resolve by iframe selector: compare the iframe's src with frame URLs.
    const src = await this.adapter
      .locator(normalizeSelector(match))
      .evaluate((el: Element) => (el as HTMLIFrameElement).src || '', null)
      .catch(() => '');
    const bySrc = src ? frames.find((f) => !f.isMain() && f.url() === src) : undefined;
    if (!bySrc)
      throw new ElementNotFoundError(`Frame "${match}" not found`, { details: { frames: frames.map((f) => ({ name: f.name(), url: redactUrl(f.url()) })) } });
    return this.wrapFrame(bySrc);
  }

  /** Text content of the first element matching `selector` in the main frame (null when absent). */
  async textContent(selector: string): Promise<string | null> {
    this.assertUsable();
    const loc = this.adapter.locator(normalizeSelector(selector));
    if ((await loc.count()) === 0) return null;
    return loc.nth(0).textContent({ timeout: this.services.config.browser.timeout });
  }

  // ---------------------------------------------------------------- interaction (selectors)

  /**
   * A Playwright-style locator (CSS, `xpath=`/`//...`, `text=`, `by.*` selectors or `[ref=eN]`):
   * strict, auto-waiting and composable (`filter`, `and`, `or`, `nth`, `getBy*`, `frameLocator`).
   * Actions are not approval-guarded unless `guardConsequential` (or
   * `security.approval.guardSelectors`) is set.
   */
  locator(selector: string, options: LocatorFilterOptions = {}): BashirLocator {
    const loc = new BashirLocator(this.adapter, normalizeSelector(selector), this.locatorHost);
    return Object.keys(options).length ? loc.filter(options) : loc;
  }
  getByRole(role: AriaRole | (string & {}), options: ByRoleOptions = {}): BashirLocator {
    return this.locator(by.role(role, options));
  }
  getByText(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.text(text, options));
  }
  getByLabel(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.label(text, options));
  }
  getByPlaceholder(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.placeholder(text, options));
  }
  getByAltText(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.altText(text, options));
  }
  getByTitle(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.title(text, options));
  }
  /** Element by test id (attribute from `browser.testIdAttribute`, default `data-testid`). */
  getByTestId(id: string | RegExp): BashirLocator {
    return this.locator(testIdSelector(id, this.locatorHost.testIdAttribute()));
  }
  /** Element by the `[ref=eN]` marker of an AI-mode aria snapshot. */
  getByRef(ref: string): BashirLocator {
    return this.locator(by.ref(ref));
  }
  /** Locates inside the iframe matched by `selector`. */
  frameLocator(selector: string): BashirFrameLocator {
    return new BashirFrameLocator(this.adapter, normalizeSelector(selector), this.locatorHost);
  }
  /** Waits for the main frame to reach a load state (Playwright's `page.waitForLoadState`). */
  async waitForLoadState(state: 'load' | 'domcontentloaded' | 'networkidle' = 'load', options: { timeout?: number } = {}): Promise<void> {
    this.assertUsable();
    await this.adapter.waitForLoadState(state, { timeout: options.timeout ?? this.services.config.browser.navigationTimeout });
  }

  /** API client sharing this page's context cookies (Playwright's `page.request`). */
  async request(): Promise<ApiRequest> {
    return this.context.request();
  }

  /** The top-level frame. */
  mainFrame(): BashirFrame {
    return this.wrapFrame(this.adapter.mainFrame());
  }

  private async resolve(
    selector: string,
    action: string,
    options: InteractionOptions,
  ): Promise<{ locator: LocatorAdapter; recovered: boolean; confidence?: number }> {
    this.assertUsable();
    const sel = normalizeSelector(selector);
    const timeout = options.timeout ?? this.services.config.browser.timeout;
    const recoverEnabled = (options.recover ?? this.services.config.recovery.enabled) && !this.services.recovery.isCancelled;
    const loc = this.adapter.locator(sel);
    let count = await loc.count();
    if (count === 0) {
      const fp = recoverEnabled ? this.services.memory.recallAnyPath(this.adapter.url(), sel) : undefined;
      try {
        await loc.waitFor({ state: 'attached', timeout: fp ? Math.min(timeout, 1500) : timeout });
        count = await loc.count();
      } catch {
        if (!fp) {
          throw new ElementNotFoundError(`No element matches selector "${selector}"`, {
            details: { selector, timeout },
            hint: 'Check the selector, or use page.smart.* to locate elements by their accessible name.',
          });
        }
        const snapshot = await this.smart.scan();
        const decision = this.services.recovery.decide({
          target: selector,
          action,
          url: redactUrl(this.adapter.url()),
          fingerprint: fp,
          candidates: snapshot.elements,
          consequential: false,
        });
        if (!decision.accepted || !decision.element) {
          throw new ElementNotFoundError(`No element matches selector "${selector}" and recovery was not confident: ${decision.reason}`, {
            details: { selector, recovery: decision.record },
          });
        }
        this.services.events.emit('locator:recovered', { pageId: this.id, target: selector, confidence: decision.confidence, strategy: 'fingerprint' });
        const frame = snapshot.frames.get(decision.element.frameIndex) ?? this.adapter.mainFrame();
        return { locator: frame.locator(`[data-bw-ref="${decision.element.ref}"]`), recovered: true, confidence: decision.confidence };
      }
    }
    if (count > 1 && options.index === undefined) {
      throw new AmbiguousElementError(`Selector "${selector}" matches ${count} elements`, {
        details: { selector, count },
        hint: 'Pass { index } or use a more specific selector.',
      });
    }
    const target = count > 1 ? loc.nth(options.index ?? 0) : loc;
    if (recoverEnabled) await this.rememberFingerprint(target, sel).catch(() => undefined);
    return { locator: target, recovered: false };
  }

  private async rememberFingerprint(locator: LocatorAdapter, selector: string): Promise<void> {
    await locator.evaluate((el: Element) => el.setAttribute('data-bw-probe', '1'), null);
    try {
      const result = await this.adapter.evaluate(scanDocument, {
        scanId: 'probe',
        includeHidden: true,
        includeNonInteractive: true,
        near: null,
        maxElements: 1,
        only: '[data-bw-probe]',
      });
      const el = result.elements[0];
      if (el) this.services.memory.remember(this.adapter.url(), selector, fingerprintOf(el, this.adapter.url()));
    } finally {
      await locator.evaluate((el: Element) => el.removeAttribute('data-bw-probe'), null).catch(() => undefined);
    }
  }

  private async guardElement(action: string, selector: string, locator: LocatorAdapter): Promise<void> {
    const d = await locator.evaluate((el: Element) => {
      const h = el as HTMLElement & { value?: string; type?: string; labels?: NodeListOf<HTMLLabelElement> | null };
      const labelled = el.getAttribute('aria-labelledby');
      const byId = labelled
        ? labelled
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' ')
        : '';
      const labels = h.labels ? [...h.labels].map((l) => l.textContent ?? '').join(' ') : '';
      const hint = el.getAttribute('data-bw-consequential') !== null;
      return {
        name: [el.getAttribute('aria-label'), byId, labels, el.getAttribute('title'), el.getAttribute('alt')].filter(Boolean).join(' '),
        text: (h.innerText || el.textContent || '').slice(0, 300),
        value: h.type === 'submit' || h.type === 'button' ? (h.value ?? '') : '',
        hint,
      };
    }, null);
    const cls = this.services.policyEngine.classify([d.name, d.text, d.value], {
      url: redactUrl(this.adapter.url()),
      hint: d.hint,
    });
    if (!cls.consequential) return;
    await this.services.approvals.require({
      action,
      target: (d.name || d.text || selector).slice(0, 200),
      url: redactUrl(this.adapter.url()),
      categories: cls.categories,
      reasons: cls.reasons,
    });
  }

  /**
   * Classifies what an activation key (Enter/Space) pressed without a selector would trigger: the focused
   * element and, for Enter inside a form, the form's submit controls.
   */
  private async guardFocused(action: string, key: string): Promise<void> {
    const text = await this.adapter.evaluate(describeActivation, { enter: isEnterKey(key) });
    await this.requireIfConsequential(action, `${key} on`, text);
  }

  /** Keyboard activation on an element: Enter on a field submits its form, so its submit controls count too. */
  private async guardActivation(action: string, locator: LocatorAdapter, key: string): Promise<void> {
    if (!ACTIVATION_KEY.test(key)) return;
    const text = await locator.evaluate(describeActivation, { enter: isEnterKey(key) });
    await this.requireIfConsequential(action, `${key} on`, text);
  }

  private async requireIfConsequential(action: string, prefix: string, text: string | null): Promise<void> {
    if (!text) return;
    const cls = this.services.policyEngine.classify([text], { url: redactUrl(this.adapter.url()) });
    if (!cls.consequential) return;
    await this.services.approvals.require({
      action,
      target: `${prefix} ${text}`.trim().slice(0, 200),
      url: redactUrl(this.adapter.url()),
      categories: cls.categories,
      reasons: cls.reasons,
    });
  }

  private async act(
    action: string,
    selector: string,
    options: InteractionOptions,
    run: (loc: LocatorAdapter, timeout: number) => Promise<Record<string, unknown> | void>,
  ): Promise<ActionResult> {
    const started = Date.now();
    const timeout = options.timeout ?? this.services.config.browser.timeout;
    try {
      const { locator, recovered, confidence } = await this.resolve(selector, action, options);
      if (options.guardConsequential && options.activationKey !== undefined) await this.guardActivation(action, locator, options.activationKey);
      else if (options.guardConsequential && GUARDED_ACTIONS.has(action)) await this.guardElement(action, selector, locator);
      const details = (await run(locator, timeout)) ?? {};
      const result: ActionResult = {
        success: true,
        action,
        target: selector,
        url: redactUrl(this.adapter.url()),
        duration: Date.now() - started,
        error: null,
        recovered,
      };
      if (confidence !== undefined) details.recoveryConfidence = confidence;
      if (Object.keys(details).length) result.details = details;
      if (action === 'click') this.services.events.emit('element:clicked', { pageId: this.id, target: selector });
      if (action === 'fill' || action === 'type') this.services.events.emit('element:filled', { pageId: this.id, target: selector });
      return result;
    } catch (error) {
      const e = toBashirWebError(error, 'INTERACTION');
      this.services.events.emit('interaction:failed', { pageId: this.id, action, target: selector, error: e.message });
      if (e.code === 'RUNTIME') throw new InteractionError(`${action} on "${selector}" failed: ${e.message}`, { cause: error, details: { selector } });
      throw e;
    }
  }

  click(
    selector: string,
    options: InteractionOptions & { button?: 'left' | 'right' | 'middle'; position?: { x: number; y: number } } = {},
  ): Promise<ActionResult> {
    return this.act('click', selector, options, async (loc, timeout) => {
      const o: Parameters<LocatorAdapter['click']>[0] = { timeout };
      if (options.button) o.button = options.button;
      if (options.position) o.position = options.position;
      if (options.force) o.force = true;
      await loc.click(o);
    });
  }

  async doubleClick(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('doubleClick', selector, options, (loc, timeout) => loc.dblclick({ timeout }));
  }

  async rightClick(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('rightClick', selector, options, (loc, timeout) => loc.click({ button: 'right', timeout }));
  }

  async hover(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('hover', selector, options, (loc, timeout) => loc.hover({ timeout }));
  }

  async tap(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('tap', selector, options, (loc, timeout) => loc.tap({ timeout }));
  }

  async focus(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('focus', selector, options, (loc, timeout) => loc.focus({ timeout }));
  }

  /** Types text key by key (appends to existing content). */
  async type(selector: string, text: string, options: InteractionOptions & { delay?: number } = {}): Promise<ActionResult> {
    return this.act('type', selector, options, (loc, timeout) => loc.type(text, { delay: options.delay ?? 0, timeout }));
  }

  /** Replaces the value of an input, textarea or contenteditable element. */
  async fill(selector: string, value: string, options: InteractionOptions = {}): Promise<ActionResult> {
    if (typeof value !== 'string') return Promise.reject(new ValidationError('fill value must be a string'));
    return this.act('fill', selector, options, (loc, timeout) => loc.fill(value, { timeout }));
  }

  /** Selects options in a <select> by value or label. */
  async select(selector: string, values: string | string[], options: InteractionOptions = {}): Promise<ActionResult> {
    const list = Array.isArray(values) ? values : [values];
    return this.act('select', selector, options, async (loc, timeout) => {
      let selected: string[];
      try {
        selected = await loc.selectOption(
          list.map((v) => ({ value: v })),
          { timeout: Math.min(timeout, 2000) },
        );
      } catch {
        selected = await loc.selectOption(
          list.map((v) => ({ label: v })),
          { timeout },
        );
      }
      return { selected };
    });
  }

  async check(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('check', selector, options, (loc, timeout) => loc.check({ timeout }));
  }

  async uncheck(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('uncheck', selector, options, (loc, timeout) => loc.uncheck({ timeout }));
  }

  /** Presses a key (e.g. "Enter", "Control+A"), optionally focusing a selector first. */
  async press(key: string, options: InteractionOptions & { selector?: string } = {}): Promise<ActionResult> {
    if (options.selector) return this.act('press', options.selector, { ...options, activationKey: key }, (loc, timeout) => loc.press(key, { timeout }));
    this.assertUsable();
    const started = Date.now();
    if (options.guardConsequential && ACTIVATION_KEY.test(key)) await this.guardFocused('press', key);
    await this.adapter.keyboard.press(key);
    return { success: true, action: 'press', target: key, url: redactUrl(this.adapter.url()), duration: Date.now() - started, error: null };
  }

  /** Uploads files into a file input. Files must be inside security.uploads.allowedDirs. */
  async uploadFile(selector: string, files: string | string[], options: InteractionOptions = {}): Promise<ActionResult> {
    let list: string[];
    try {
      list = (Array.isArray(files) ? files : [files]).map((f) => validateUploadPath(f, this.services.config.security.uploads.allowedDirs));
    } catch (error) {
      return Promise.reject(error);
    }
    return this.act('upload', selector, options, async (loc, timeout) => {
      await loc.setInputFiles(list, { timeout });
      return { files: list.length };
    });
  }

  /** Drags one element onto another. */
  async dragAndDrop(source: string, target: string, options: InteractionOptions = {}): Promise<ActionResult> {
    const { locator: dest } = await this.resolve(target, 'drop', options);
    return this.act('dragAndDrop', source, options, (loc, timeout) => loc.dragTo(dest, { timeout }));
  }

  /** Scrolls the page or an element into view. Returns the resulting scroll position. */
  async scroll(options: ScrollOptions = {}): Promise<ActionResult> {
    this.assertUsable();
    const started = Date.now();
    if (options.selector) {
      await this.act('scrollIntoView', options.selector, {}, (loc, timeout) => loc.scrollIntoView({ timeout }));
    } else {
      await this.adapter.evaluate(
        (o: { to?: 'top' | 'bottom' | { x?: number; y?: number }; by?: { x?: number; y?: number } }) => {
          if (o.to === 'top') window.scrollTo(0, 0);
          else if (o.to === 'bottom') window.scrollTo(window.scrollX, document.documentElement.scrollHeight);
          else if (o.to) window.scrollTo(o.to.x ?? window.scrollX, o.to.y ?? window.scrollY);
          else window.scrollBy(o.by?.x ?? 0, o.by?.y ?? window.innerHeight * 0.8);
        },
        { ...(options.to !== undefined ? { to: options.to } : {}), ...(options.by !== undefined ? { by: options.by } : {}) },
      );
    }
    const pos = await this.adapter.evaluate(
      () => ({ x: window.scrollX, y: window.scrollY, atBottom: Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 2 }),
      null,
    );
    return {
      success: true,
      action: 'scroll',
      target: options.selector ?? JSON.stringify(options.to ?? options.by ?? 'down'),
      url: redactUrl(this.adapter.url()),
      duration: Date.now() - started,
      error: null,
      details: pos,
    };
  }

  /** Waits for a selector state, text, URL, load state, network idle or a fixed time. */
  async waitFor(options: WaitOptions | string): Promise<ActionResult> {
    this.assertUsable();
    const o: WaitOptions = typeof options === 'string' ? { selector: options } : options;
    const started = Date.now();
    const timeout = o.timeout ?? this.services.config.browser.timeout;
    let target = 'time';
    try {
      if (o.selector) {
        target = o.selector;
        await this.adapter
          .locator(normalizeSelector(o.selector))
          .nth(0)
          .waitFor({ state: o.state ?? 'visible', timeout });
      } else if (o.text) {
        target = `text:${o.text}`;
        await this.adapter.waitForFunction((t: string) => document.body?.innerText.includes(t) ?? false, o.text, { timeout, polling: 100 });
      } else if (o.url) {
        target = `url:${String(o.url)}`;
        await this.navigation.waitForUrlChange({ timeout, matches: o.url });
      } else if (o.networkIdle) {
        target = 'networkidle';
        await this.navigation.waitForNetworkIdle(timeout);
      } else if (o.loadState) {
        target = o.loadState;
        await this.adapter.waitForLoadState(o.loadState, { timeout });
      } else if (o.time !== undefined) {
        if (o.time < 0 || o.time > 300_000) throw new ValidationError('wait time must be between 0 and 300000 ms');
        await this.adapter.waitForTimeout(o.time);
      } else throw new ValidationError('waitFor requires selector, text, url, networkIdle, loadState or time');
    } catch (error) {
      const e = toBashirWebError(error);
      if (e instanceof TimeoutError || e.code === 'TIMEOUT')
        throw new TimeoutError(`Timed out after ${timeout}ms waiting for ${target}`, { cause: error, details: { target, timeout } });
      throw e;
    }
    return { success: true, action: 'wait', target, url: redactUrl(this.adapter.url()), duration: Date.now() - started, error: null };
  }

  /** The page's `localStorage` for its current origin (Playwright's `page.localStorage`). */
  get localStorage(): WebStorageAdapter {
    return this.webStorage('local');
  }

  /** The page's `sessionStorage` for its current origin. */
  get sessionStorage(): WebStorageAdapter {
    return this.webStorage('session');
  }

  private webStorage(kind: 'local' | 'session'): WebStorageAdapter {
    const run = async <T>(fn: (s: WebStorageAdapter) => Promise<T>): Promise<T> => {
      this.assertUsable();
      try {
        return await fn(this.adapter.webStorage(kind));
      } catch (error) {
        throw toBashirWebError(error, 'RUNTIME');
      }
    };
    const str = (what: string, v: unknown): string => {
      if (typeof v !== 'string') throw new ValidationError(`${what} must be a string`);
      return v;
    };
    return {
      getItem: async (name) => run((s) => s.getItem(str('name', name))),
      setItem: async (name, value) => run((s) => s.setItem(str('name', name), str('value', value))),
      removeItem: async (name) => run((s) => s.removeItem(str('name', name))),
      clear: async () => run((s) => s.clear()),
      items: async () => run((s) => s.items()),
    };
  }

  /** Mouse, keyboard and touch primitives (coordinates are viewport CSS pixels). */
  get mouse(): PageAdapter['mouse'] {
    return this.adapter.mouse;
  }
  get keyboard(): PageAdapter['keyboard'] {
    return this.adapter.keyboard;
  }
  get touchscreen(): PageAdapter['touchscreen'] {
    return this.adapter.touchscreen;
  }

  /** Runs `trigger` and resolves with the download it starts (after it is saved and policy-checked). */
  async waitForDownload(trigger: () => Promise<unknown>, timeout = this.services.config.browser.timeout): Promise<DownloadRecord> {
    this.assertUsable();
    const before = this.downloadRecords.length;
    const pendingBefore = new Set(this.pendingDownloads);
    await trigger();
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const fresh = [...this.pendingDownloads].filter((p) => !pendingBefore.has(p));
      if (fresh.length) return fresh[0]!;
      if (this.downloadRecords.length > before) return this.downloadRecords[before]!;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new TimeoutError(`No download started within ${timeout}ms`);
  }

  /** Runs `trigger` and resolves with the popup/new tab it opens. */
  async waitForPopup(trigger: () => Promise<unknown>, timeout = this.services.config.browser.timeout): Promise<BashirPage> {
    this.assertUsable();
    const popup = new Promise<PageAdapter>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new TimeoutError(`No popup opened within ${timeout}ms`));
      }, timeout);
      const off = this.adapter.on('popup', (p) => {
        clearTimeout(timer);
        off();
        resolve(p);
      });
    });
    await trigger();
    const adapter = await popup;
    const page = this.context.wrapExistingPage(adapter);
    await adapter.waitForLoadState('domcontentloaded', { timeout }).catch(() => undefined);
    return page;
  }

  // ---------------------------------------------------------------- element state (no waiting)

  /** Counts elements matching `selector` without waiting. */
  async count(selector: string): Promise<number> {
    this.assertUsable();
    return this.adapter.locator(normalizeSelector(selector)).count();
  }

  private async single(selector: string, options: QueryOptions, need: boolean): Promise<LocatorAdapter | null> {
    this.assertUsable();
    const loc = this.adapter.locator(normalizeSelector(selector));
    const n = await loc.count();
    if (n === 0) {
      if (!need) return null;
      throw new ElementNotFoundError(`No element matches selector "${selector}"`, { details: { selector } });
    }
    if (options.index !== undefined) {
      if (!Number.isInteger(options.index) || options.index < 0 || options.index >= n)
        throw new ValidationError(`index ${options.index} is out of range (${n} matches)`);
      return loc.nth(options.index);
    }
    if (n > 1)
      throw new AmbiguousElementError(`Selector "${selector}" matches ${n} elements`, {
        details: { selector, count: n },
        hint: 'Pass { index } or refine the selector.',
      });
    return loc;
  }

  /** True when an element matches and is visible. Missing elements are not visible. */
  async isVisible(selector: string, options: QueryOptions = {}): Promise<boolean> {
    const loc = await this.single(selector, options, false);
    return loc ? (await loc.state()).visible : false;
  }

  async isHidden(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return !(await this.isVisible(selector, options));
  }

  async isEnabled(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return (await (await this.single(selector, options, true))!.state()).enabled;
  }

  async isDisabled(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return !(await this.isEnabled(selector, options));
  }

  async isEditable(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return (await (await this.single(selector, options, true))!.state()).editable;
  }

  /** Checked state of a checkbox/radio (or ARIA checked); throws for other elements. */
  async isChecked(selector: string, options: QueryOptions = {}): Promise<boolean> {
    const checked = (await (await this.single(selector, options, true))!.state()).checked;
    if (checked === null) throw new ValidationError(`Element "${selector}" is not a checkbox or radio`);
    return checked;
  }

  /** Current value of an input, textarea or select. */
  async inputValue(selector: string, options: QueryOptions = {}): Promise<string> {
    return (await this.single(selector, options, true))!.inputValue({ timeout: this.services.config.browser.timeout });
  }

  /** Rendered text of an element (respects CSS, unlike textContent). */
  async innerText(selector: string, options: QueryOptions = {}): Promise<string> {
    return (await this.single(selector, options, true))!.innerText({ timeout: this.services.config.browser.timeout });
  }

  async innerHTML(selector: string, options: QueryOptions = {}): Promise<string> {
    return (await this.single(selector, options, true))!.innerHTML({ timeout: this.services.config.browser.timeout });
  }

  /** Attribute value, or null when the element lacks it. */
  async getAttribute(selector: string, name: string, options: QueryOptions = {}): Promise<string | null> {
    return (await this.single(selector, options, true))!.getAttribute(name, { timeout: this.services.config.browser.timeout });
  }

  /** Text content of every element matching `selector`. */
  async allTextContents(selector: string): Promise<string[]> {
    this.assertUsable();
    return this.adapter.locator(normalizeSelector(selector)).allTextContents();
  }

  /** Rendered text of every element matching `selector`. */
  async allInnerTexts(selector: string): Promise<string[]> {
    this.assertUsable();
    return this.adapter.locator(normalizeSelector(selector)).allInnerTexts();
  }

  // ---------------------------------------------------------------- more element actions

  /** Clears an input or textarea. */
  async clear(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('clear', selector, options, (loc, timeout) => loc.clear({ timeout }));
  }

  /** Sets a checkbox/radio to the given state (no-op when it already matches). */
  async setChecked(selector: string, checked: boolean, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act(checked ? 'check' : 'uncheck', selector, options, (loc, timeout) => loc.setChecked(checked, { timeout }));
  }

  /** Selects all text of an input or element. */
  async selectText(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('selectText', selector, options, (loc, timeout) => loc.selectText({ timeout }));
  }

  /** Removes focus from an element. */
  async blur(selector: string, options: InteractionOptions = {}): Promise<ActionResult> {
    return this.act('blur', selector, options, (loc, timeout) => loc.blur({ timeout }));
  }

  /** Dispatches a DOM event (e.g. "click", "dragstart") on an element regardless of visibility. */
  async dispatchEvent(selector: string, type: string, eventInit: Record<string, unknown> = {}, options: InteractionOptions = {}): Promise<ActionResult> {
    if (typeof type !== 'string' || !type) return Promise.reject(new ValidationError('Event type must be a non-empty string'));
    return this.act('dispatchEvent', selector, options, (loc, timeout) => loc.dispatchEvent(type, eventInit, { timeout }));
  }

  /**
   * Drops files or data onto an element (drag-and-drop upload zones). Files must be inside
   * `security.uploads.allowedDirs`, as with `uploadFile`.
   */
  async dropFiles(
    selector: string,
    payload: { files?: string | string[]; data?: Record<string, string> },
    options: InteractionOptions = {},
  ): Promise<ActionResult> {
    let files: string[];
    try {
      files = payload.files === undefined ? [] : (Array.isArray(payload.files) ? payload.files : [payload.files]).map((f) => this.checkUpload(f));
      if (!files.length && !payload.data) throw new ValidationError('dropFiles needs files or data');
    } catch (error) {
      return Promise.reject(error);
    }
    return this.act('drop', selector, options, async (loc, timeout) => {
      const p: { files?: string[]; data?: Record<string, string> } = {};
      if (files.length) p.files = files;
      if (payload.data) p.data = payload.data;
      await loc.drop(p, { timeout });
      return { files: files.length };
    });
  }

  /**
   * Handles a native file chooser opened by `trigger` (e.g. clicking a styled "Upload" button) and
   * selects `files`, which must be inside `security.uploads.allowedDirs`.
   */
  async chooseFiles(trigger: () => Promise<unknown>, files: string | string[], timeout = this.services.config.browser.timeout): Promise<ActionResult> {
    this.assertUsable();
    const started = Date.now();
    const paths = (Array.isArray(files) ? files : [files]).map((f) => this.checkUpload(f));
    const chooser = new Promise<FileChooserAdapter>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new TimeoutError(`No file chooser opened within ${timeout}ms`, { details: { timeout } }));
      }, timeout);
      const off = this.adapter.on('filechooser', (fc) => {
        clearTimeout(timer);
        off();
        resolve(fc);
      });
    });
    await trigger();
    const fc = await chooser;
    if (paths.length > 1 && !fc.isMultiple()) throw new ValidationError('The file chooser accepts a single file');
    await fc.setFiles(paths, { timeout });
    return {
      success: true,
      action: 'chooseFiles',
      target: 'filechooser',
      url: redactUrl(this.adapter.url()),
      duration: Date.now() - started,
      error: null,
      details: { files: paths.length },
    };
  }

  private checkUpload(file: string): string {
    return validateUploadPath(file, this.services.config.security.uploads.allowedDirs);
  }

  /** Outlines matching elements in the page for debugging (headed mode). */
  async highlight(selector: string): Promise<void> {
    this.assertUsable();
    await this.adapter.locator(normalizeSelector(selector)).highlight();
  }

  // ---------------------------------------------------------------- accessibility snapshot

  /**
   * YAML accessibility snapshot of the page (or of `selector`). In `ai` mode every interactive node
   * carries a `[ref=eN]` marker that `by.ref("eN")` (selector `aria-ref=eN`) resolves to.
   */
  async ariaSnapshot(options: AriaSnapshotOptions & { selector?: string } = {}): Promise<string> {
    this.assertUsable();
    const { selector, ...rest } = options;
    if (selector) return (await this.single(selector, {}, true))!.ariaSnapshot(rest.timeout === undefined ? {} : { timeout: rest.timeout });
    return this.adapter.ariaSnapshot(rest);
  }

  // ---------------------------------------------------------------- output: PDF, video, screencast

  /** Prints the page to PDF (Chromium only). Emulates print media unless `emulateMedia` set otherwise. */
  async pdf(options: PdfOptions & { path?: string } = {}): Promise<PdfResult> {
    this.assertUsable();
    if (this.context.browser.engine !== 'chromium') throw new ValidationError('PDF generation is only supported in Chromium');
    const { path: requested, ...rest } = options;
    const path = requested ? confineOutput(this.services, requested) : undefined;
    const buffer = await this.adapter.pdf(rest);
    if (path) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, buffer);
      noteArtifact(this.services, 'pdf', path);
    }
    return { buffer, path: path ?? null, bytes: buffer.byteLength, url: redactUrl(this.adapter.url()) };
  }

  /**
   * The page's video when its context records video (`newContext({ recordVideo: { dir } })`).
   * The file is complete after the page or context closes.
   */
  video(): { path(): Promise<string>; saveAs(path: string): Promise<void>; delete(): Promise<void> } | null {
    const v = this.adapter.video();
    if (!v) return null;
    return {
      path: () => v.path(),
      saveAs: async (path) => {
        const out = confineOutput(this.services, path);
        await v.saveAs(out);
        noteArtifact(this.services, 'videos', out);
      },
      delete: () => v.delete(),
    };
  }

  /** Streams JPEG frames of the page (and/or writes a video to `path`) until `stopScreencast()`. */
  async startScreencast(
    options: { path?: string; onFrame?: (frame: ScreencastFrame) => void | Promise<void>; size?: Viewport; quality?: number } = {},
  ): Promise<void> {
    this.assertUsable();
    if (!options.path && !options.onFrame) throw new ValidationError('startScreencast needs a path or an onFrame callback');
    if (options.quality !== undefined && !(options.quality >= 0 && options.quality <= 100)) throw new ValidationError('quality must be within [0, 100]');
    const opts = options.path ? { ...options, path: confineOutput(this.services, options.path) } : options;
    if (opts.path) mkdirSync(dirname(opts.path), { recursive: true });
    await this.adapter.startScreencast(opts);
  }

  async stopScreencast(): Promise<void> {
    return this.adapter.stopScreencast();
  }

  // ---------------------------------------------------------------- emulation

  /** Emulates media type and user preferences (`null` resets an item). */
  async emulateMedia(options: MediaEmulation): Promise<void> {
    this.assertUsable();
    await this.adapter.emulateMedia(options);
  }

  /** Resizes the viewport. */
  async setViewport(viewport: Viewport): Promise<void> {
    this.assertUsable();
    if (!(viewport.width > 0 && viewport.height > 0)) throw new ValidationError('Viewport width and height must be positive');
    await this.adapter.setViewport({ width: Math.round(viewport.width), height: Math.round(viewport.height) });
  }

  viewport(): Viewport | null {
    return this.adapter.viewport();
  }

  /** Headers added to every request from this page. */
  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<void> {
    this.assertUsable();
    for (const [k, v] of Object.entries(headers))
      if (typeof v !== 'string' || /[\r\n]/.test(k + v)) throw new ValidationError(`Invalid header ${JSON.stringify(k)}`);
    await this.adapter.setExtraHTTPHeaders(headers);
  }

  /**
   * Fake timers: `page.clock.install({ time })`, then `fastForward`, `runFor`, `pauseAt`, `resume`,
   * `setFixedTime` or `setSystemTime` control Date, setTimeout, setInterval and requestAnimationFrame.
   */
  get clock(): ClockAdapter {
    return this.adapter.clock;
  }

  /** JS/CSS coverage (Chromium only; null on other engines). */
  get coverage(): CoverageAdapter | null {
    return this.adapter.coverage;
  }

  // ---------------------------------------------------------------- scripts (local API only)

  /** Runs a script in the page and its frames before any page script, on every navigation. */
  async addInitScript<A>(script: string | ((arg: A) => unknown), arg?: A): Promise<void> {
    this.assertUsable();
    assertCodeExecution(this.services, 'page.addInitScript');
    await this.adapter.addInitScript(scriptSource(script as (arg: never) => unknown, arg));
  }

  /** Injects a `<script>` (inline `content` or `url`, loaded under the network policy). */
  async addScriptTag(options: { content?: string; url?: string; type?: string }): Promise<void> {
    this.assertUsable();
    assertCodeExecution(this.services, 'page.addScriptTag');
    if (!options.content && !options.url) throw new ValidationError('addScriptTag needs content or url');
    await this.adapter.addScriptTag(options);
  }

  /** Injects a `<style>` (inline `content`) or stylesheet link (`url`). */
  async addStyleTag(options: { content?: string; url?: string }): Promise<void> {
    this.assertUsable();
    if (!options.content && !options.url) throw new ValidationError('addStyleTag needs content or url');
    await this.adapter.addStyleTag(options);
  }

  /** Exposes a Node.js function to the page as `window[name]` (returns a promise in the page). */
  async exposeFunction(name: string, fn: (...args: never[]) => unknown): Promise<void> {
    this.assertUsable();
    assertCodeExecution(this.services, 'page.exposeFunction');
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new ValidationError('Function name must be a valid JavaScript identifier');
    await this.adapter.exposeFunction(name, fn as (...args: unknown[]) => unknown);
  }

  /** Waits until `fn` returns a truthy value in the page. */
  async waitForFunction<A>(fn: (arg: A) => unknown, arg?: A, options: { timeout?: number; polling?: number } = {}): Promise<void> {
    this.assertUsable();
    assertCodeExecution(this.services, 'page.waitForFunction');
    const timeout = options.timeout ?? this.services.config.browser.timeout;
    try {
      await this.adapter.waitForFunction(fn, arg as A, { ...options, timeout });
    } catch (error) {
      if (/timeout/i.test((error as Error).message))
        throw new TimeoutError(`waitForFunction timed out after ${timeout}ms`, { cause: error, details: { timeout } });
      throw toBashirWebError(error, 'RUNTIME');
    }
  }

  // ---------------------------------------------------------------- overlays, mocking, network waits

  /**
   * Registers a handler for an overlay that can block actions (cookie banner, newsletter modal).
   * Whenever an element matching `selector` is visible before an action, the handler runs first.
   * The handler is your code: it decides what to click (a "Reject all" button, for instance).
   */
  async addLocatorHandler(
    selector: string,
    handler: (page: BashirPage) => Promise<void>,
    options: { times?: number; noWaitAfter?: boolean } = {},
  ): Promise<void> {
    this.assertUsable();
    await this.adapter.addLocatorHandler(normalizeSelector(selector), () => handler(this), options);
  }

  async removeLocatorHandler(selector: string): Promise<void> {
    await this.adapter.removeLocatorHandler(normalizeSelector(selector));
  }

  /**
   * Serves matching requests from a HAR file. Missing entries are aborted by default; with
   * `notFound: "fallback"` they go to the network under the normal network policy.
   */
  async routeFromHAR(path: string, options: HarReplayOptions = {}): Promise<void> {
    this.assertUsable();
    const { existsSync } = await import('node:fs');
    if (!options.update && !existsSync(path)) throw new ValidationError(`HAR file not found: ${path}`);
    await this.adapter.routeFromHAR(options.update ? confineOutput(this.services, path) : path, options);
  }

  /** Answers matching requests from a handler or canned response (see `NetworkMonitor.mock`). */
  async mock(...args: Parameters<NetworkMonitor['mock']>): ReturnType<NetworkMonitor['mock']> {
    this.assertUsable();
    return this.network.mock(...args);
  }

  /** Removes page mocks for `match` (optionally only those registered with `handler`); Playwright's `page.unroute`. */
  async unmock(...args: Parameters<NetworkMonitor['unmock']>): Promise<number> {
    return this.network.unmock(...args);
  }

  /**
   * Replaces the server for WebSockets whose URL matches: the handler receives a connection to the
   * page and can send messages, react to them and close. No network connection is made.
   */
  async mockWebSocket(match: UrlMatch, handler: (ws: MockWebSocketConnection) => void): Promise<() => Promise<void>> {
    this.assertUsable();
    return this.adapter.mockWebSocket((url) => urlMatches(match, url), handler);
  }

  /** Resolves with the next matching request (URL and headers redacted). */
  async waitForRequest(...args: Parameters<NetworkMonitor['waitForRequest']>): ReturnType<NetworkMonitor['waitForRequest']> {
    this.assertUsable();
    return this.network.waitForRequest(...args);
  }

  /** Resolves with the next matching response; its body can be read once. */
  async waitForResponse(match: UrlMatch, options: { timeout?: number; status?: number } = {}): Promise<CapturedResponse> {
    this.assertUsable();
    return this.network.waitForResponse(match, { timeout: this.services.config.browser.timeout, ...options });
  }

  /** Web workers currently running in the page. */
  workers(): Array<{ url: string }> {
    return this.adapter.workers().map((w) => ({ url: redactUrl(w.url) }));
  }

  /** Asks the engine to run garbage collection (useful for leak checks). */
  async requestGC(): Promise<void> {
    this.assertUsable();
    await this.adapter.requestGC();
  }

  /** Opens the Playwright Inspector and pauses the script. Only available in headed mode. */
  async pause(): Promise<void> {
    this.assertUsable();
    if (this.services.config.browser.headless) throw new ValidationError('page.pause() needs a headed browser (browser.headless: false)');
    await this.adapter.pause();
  }

  /** Remove listeners and close the page (alias of close used by owners). */
  async dispose(): Promise<void> {
    await this.close();
  }
}
