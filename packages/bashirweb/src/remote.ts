import {
  AmbiguousElementError,
  ApprovalRequiredError,
  BashirWebError,
  BrowserConnectionError,
  BrowserLaunchError,
  CancelledError,
  ConfigurationError,
  CrawlError,
  ElementNotFoundError,
  ExtractionError,
  InteractionError,
  NavigationError,
  RuntimeError,
  SearchError,
  SecurityError,
  SessionError,
  TimeoutError,
  ValidationError,
  AssertionError,
  TestError,
  WorkflowError,
  sleep,
  type ErrorCode,
  type SerializedError,
} from '@dream_engine/core';
import type {
  ActionResult,
  FillFormOptions,
  FillFormResult,
  FormInfo,
  LayoutInspection,
  NavigationPolicy,
  NavigationResult,
  PageInspection,
  ScreenshotResult,
  ScrollOptions,
  SmartElement,
  SmartOptions,
  Target,
  VisibleElement,
  WaitOptions,
  ExtractPageOptions,
  MediaEmulation,
  PdfOptions,
  QueryOptions,
  Viewport,
} from '@dream_engine/browser';
import type { ExtractedDocument } from '@dream_engine/extraction';

const ERRORS: Record<ErrorCode, new (message: string, options?: { details?: Record<string, unknown>; retryable?: boolean; hint?: string }) => BashirWebError> =
  {
    BROWSER_LAUNCH: BrowserLaunchError,
    BROWSER_CONNECTION: BrowserConnectionError,
    NAVIGATION: NavigationError,
    ELEMENT_NOT_FOUND: ElementNotFoundError,
    AMBIGUOUS_ELEMENT: AmbiguousElementError,
    INTERACTION: InteractionError,
    TIMEOUT: TimeoutError,
    SEARCH: SearchError,
    CRAWL: CrawlError,
    EXTRACTION: ExtractionError,
    SESSION: SessionError,
    WORKFLOW: WorkflowError,
    SECURITY: SecurityError,
    APPROVAL_REQUIRED: ApprovalRequiredError,
    CONFIGURATION: ConfigurationError,
    RUNTIME: RuntimeError,
    CANCELLED: CancelledError,
    VALIDATION: ValidationError,
    ASSERT: AssertionError,
    TEST: TestError,
  };

/** Rebuilds a typed BashirWeb error from its serialized form. */
export function deserializeError(e: SerializedError | undefined, status: number): BashirWebError {
  if (!e) return new RuntimeError(`Remote request failed with HTTP ${status}`, { retryable: status >= 500 });
  const Ctor = ERRORS[e.code] ?? RuntimeError;
  const err = new Ctor(e.message, { ...(e.details ? { details: e.details } : {}), retryable: e.retryable, ...(e.hint ? { hint: e.hint } : {}) });
  return err;
}

/** Minimal HTTP client for the hosted BashirWeb API. */
export class RemoteClient {
  constructor(
    readonly endpoint: string,
    private readonly token: string | undefined,
    private readonly timeout = 120_000,
  ) {
    if (!/^https?:\/\//.test(endpoint)) throw new ConfigurationError('Remote endpoint must be an http(s) URL');
    if (endpoint.startsWith('http://') && token && !/^http:\/\/(localhost|127\.|\[::1\])/.test(endpoint)) {
      throw new ConfigurationError('Refusing to send a token over plain HTTP to a non-local endpoint; use https');
    }
  }

  async request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new TimeoutError(`Remote request timed out after ${this.timeout}ms`)), this.timeout);
    const onAbort = () => controller.abort(new CancelledError('Remote request cancelled'));
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(new URL(path, this.endpoint.endsWith('/') ? this.endpoint : `${this.endpoint}/`), {
        method,
        headers: {
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      const text = await res.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        throw new RuntimeError(`Remote returned non-JSON response (HTTP ${res.status})`);
      }
      if (!res.ok) throw deserializeError((data as { error?: SerializedError } | null)?.error, res.status);
      return data as T;
    } catch (error) {
      if (error instanceof BashirWebError) throw error;
      const reason = controller.signal.reason as unknown;
      if (controller.signal.aborted && reason instanceof BashirWebError) throw reason;
      throw new BrowserConnectionError(`Cannot reach BashirWeb server at ${this.endpoint}: ${(error as Error).message}`, { cause: error, retryable: true });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Polls a job until it finishes. */
  async waitForJob<T>(jobId: string, signal?: AbortSignal): Promise<T> {
    for (;;) {
      const job = await this.request<{ status: string; result: T; error: SerializedError | null }>(
        'GET',
        `v1/jobs/${encodeURIComponent(jobId)}?wait=20000`,
        undefined,
        signal,
      );
      if (job.status === 'completed') return job.result;
      if (job.status === 'failed' || job.status === 'cancelled') throw deserializeError(job.error ?? undefined, 500);
      if (signal?.aborted) {
        await this.request('DELETE', `v1/jobs/${encodeURIComponent(jobId)}`).catch(() => undefined);
        throw new CancelledError('Cancelled while waiting for job');
      }
      await sleep(250, signal);
    }
  }
}

/** Smart (description-based) interaction available in both local and remote runtimes. */
export interface WebSmart {
  find(target: Target, options?: SmartOptions): Promise<SmartElement>;
  findAll(target: Target, options?: SmartOptions): Promise<SmartElement[]>;
  click(target: Target, options?: SmartOptions & { button?: 'left' | 'right' | 'middle'; clickCount?: number }): Promise<ActionResult>;
  hover(target: Target, options?: SmartOptions): Promise<ActionResult>;
  fill(target: Target, value: string, options?: SmartOptions & { sensitive?: boolean }): Promise<ActionResult>;
  type(target: Target, text: string, options?: SmartOptions & { delay?: number }): Promise<ActionResult>;
  press(target: Target, key: string, options?: SmartOptions): Promise<ActionResult>;
  select(target: Target, value: string | string[], options?: SmartOptions): Promise<ActionResult>;
  check(target: Target, options?: SmartOptions): Promise<ActionResult>;
  uncheck(target: Target, options?: SmartOptions): Promise<ActionResult>;
  inspect(options?: { limit?: number; includeHidden?: boolean }): Promise<PageInspection>;
  inspectForms(): Promise<FormInfo[]>;
  inspectForm(target?: number | string): Promise<FormInfo>;
  fillForm(data: Record<string, string | number | boolean | string[]>, options?: FillFormOptions): Promise<FillFormResult>;
}

export interface WebVisual {
  inspectLayout(): Promise<LayoutInspection>;
  getVisibleElements(options?: { interactiveOnly?: boolean; limit?: number }): Promise<VisibleElement[]>;
}

/**
 * Page API shared by local pages (`BashirPage`) and remote pages (`RemotePage`).
 * `url()` is synchronous locally and asynchronous remotely — `await page.url()` works for both.
 */
export interface WebPage {
  readonly id: string;
  url(): string | Promise<string>;
  title(): Promise<string>;
  content(): Promise<string>;
  goto(url: string, policy?: NavigationPolicy): Promise<NavigationResult>;
  reload(policy?: NavigationPolicy): Promise<NavigationResult>;
  back(policy?: NavigationPolicy): Promise<NavigationResult | null>;
  forward(policy?: NavigationPolicy): Promise<NavigationResult | null>;
  click(selector: string, options?: { timeout?: number }): Promise<ActionResult>;
  doubleClick(selector: string, options?: { timeout?: number }): Promise<ActionResult>;
  hover(selector: string, options?: { timeout?: number }): Promise<ActionResult>;
  focus(selector: string, options?: { timeout?: number }): Promise<ActionResult>;
  fill(selector: string, value: string, options?: { timeout?: number }): Promise<ActionResult>;
  type(selector: string, text: string, options?: { timeout?: number; delay?: number }): Promise<ActionResult>;
  select(selector: string, values: string | string[], options?: { timeout?: number }): Promise<ActionResult>;
  check(selector: string, options?: { timeout?: number }): Promise<ActionResult>;
  uncheck(selector: string, options?: { timeout?: number }): Promise<ActionResult>;
  press(key: string, options?: { timeout?: number; selector?: string }): Promise<ActionResult>;
  scroll(options?: ScrollOptions): Promise<ActionResult>;
  waitFor(options: WaitOptions | string): Promise<ActionResult>;
  extract(options: ExtractPageOptions & { format: 'text' | 'markdown' | 'html' }): Promise<string>;
  extract(options?: ExtractPageOptions & { format?: 'json' | 'structured' }): Promise<ExtractedDocument>;
  screenshot(options?: { fullPage?: boolean; selector?: string; type?: 'png' | 'jpeg'; quality?: number }): Promise<ScreenshotResult>;
  inspect(options?: { limit?: number; includeHidden?: boolean }): Promise<PageInspection>;
  /** YAML accessibility snapshot; `mode: "ai"` adds [ref=eN] markers usable as `aria-ref=eN` selectors. */
  ariaSnapshot(options?: { mode?: 'default' | 'ai'; depth?: number; selector?: string; timeout?: number }): Promise<string>;
  /** Chromium only. Remotely the PDF is returned inline (`path` is ignored). */
  pdf(options?: PdfOptions): Promise<{ buffer: Buffer; bytes: number; url: string }>;
  count(selector: string): Promise<number>;
  isVisible(selector: string, options?: QueryOptions): Promise<boolean>;
  isHidden(selector: string, options?: QueryOptions): Promise<boolean>;
  isEnabled(selector: string, options?: QueryOptions): Promise<boolean>;
  isDisabled(selector: string, options?: QueryOptions): Promise<boolean>;
  isEditable(selector: string, options?: QueryOptions): Promise<boolean>;
  isChecked(selector: string, options?: QueryOptions): Promise<boolean>;
  inputValue(selector: string, options?: QueryOptions): Promise<string>;
  innerText(selector: string, options?: QueryOptions): Promise<string>;
  innerHTML(selector: string, options?: QueryOptions): Promise<string>;
  getAttribute(selector: string, name: string, options?: QueryOptions): Promise<string | null>;
  allTextContents(selector: string): Promise<string[]>;
  clear(selector: string, options?: { timeout?: number }): Promise<ActionResult>;
  setChecked(selector: string, checked: boolean, options?: { timeout?: number }): Promise<ActionResult>;
  emulateMedia(options: MediaEmulation): Promise<void>;
  setViewport(viewport: Viewport): Promise<void>;
  readonly smart: WebSmart;
  readonly visual: WebVisual;
  close(): Promise<void>;
}

/** A page living in a remote BashirWeb server. */
export class RemotePage implements WebPage {
  readonly smart: WebSmart;
  readonly visual: WebVisual;
  private closed = false;

  constructor(
    private readonly client: RemoteClient,
    readonly sessionId: string,
    readonly id: string,
    private readonly onClose?: () => Promise<void>,
  ) {
    const a = <T>(action: string, args: Record<string, unknown> = {}) => this.action<T>(action, args);
    this.smart = {
      find: (target, options) => a('smart.find', { target, options }),
      findAll: (target, options) => a('smart.findAll', { target, options }),
      click: (target, options) => a('smart.click', { target, options }),
      hover: (target, options) => a('smart.hover', { target, options }),
      fill: (target, value, options) => a('smart.fill', { target, value, options }),
      type: (target, text, options) => a('smart.type', { target, text, options }),
      press: (target, key, options) => a('smart.press', { target, key, options }),
      select: (target, value, options) => a('smart.select', { target, value, options }),
      check: (target, options) => a('smart.check', { target, options }),
      uncheck: (target, options) => a('smart.uncheck', { target, options }),
      inspect: (options) => a('smart.inspect', { options }),
      inspectForms: () => a('smart.inspectForms'),
      inspectForm: (form) => a('smart.inspectForm', form === undefined ? {} : { form }),
      fillForm: (data, options) => a('smart.fillForm', { data, options }),
    };
    this.visual = {
      inspectLayout: () => a('visual.inspectLayout'),
      getVisibleElements: (options) => a('visual.getVisibleElements', { options }),
    };
  }

  private async action<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) throw new SessionError('Page is closed');
    const clean = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
    const r = await this.client.request<{ result: T }>(
      'POST',
      `v1/sessions/${encodeURIComponent(this.sessionId)}/pages/${encodeURIComponent(this.id)}/actions`,
      { action, args: clean },
    );
    return r.result;
  }

  url(): Promise<string> {
    return this.action('url');
  }
  title(): Promise<string> {
    return this.action('title');
  }
  content(): Promise<string> {
    return this.action('content');
  }
  goto(url: string, policy: NavigationPolicy = {}): Promise<NavigationResult> {
    return this.action('goto', { url, options: policy });
  }
  reload(policy: NavigationPolicy = {}): Promise<NavigationResult> {
    return this.action('reload', { options: policy });
  }
  back(policy: NavigationPolicy = {}): Promise<NavigationResult | null> {
    return this.action('back', { options: policy });
  }
  forward(policy: NavigationPolicy = {}): Promise<NavigationResult | null> {
    return this.action('forward', { options: policy });
  }
  click(selector: string, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('click', { selector, options });
  }
  doubleClick(selector: string, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('doubleClick', { selector, options });
  }
  hover(selector: string, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('hover', { selector, options });
  }
  focus(selector: string, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('focus', { selector, options });
  }
  fill(selector: string, value: string, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('fill', { selector, value, options });
  }
  type(selector: string, text: string, options: { timeout?: number; delay?: number } = {}): Promise<ActionResult> {
    return this.action('type', { selector, text, options });
  }
  select(selector: string, values: string | string[], options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('select', { selector, value: values, options });
  }
  check(selector: string, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('check', { selector, options });
  }
  uncheck(selector: string, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('uncheck', { selector, options });
  }
  press(key: string, options: { timeout?: number; selector?: string } = {}): Promise<ActionResult> {
    const { selector, ...rest } = options;
    return this.action('press', { key, ...(selector ? { selector } : {}), options: rest });
  }
  scroll(options: ScrollOptions = {}): Promise<ActionResult> {
    return this.action('scroll', { options });
  }
  waitFor(options: WaitOptions | string): Promise<ActionResult> {
    if (typeof options === 'object' && options.url instanceof RegExp)
      throw new ValidationError('RegExp URL matchers are not supported remotely; pass a string');
    return this.action('waitFor', { options: typeof options === 'string' ? { selector: options } : options });
  }
  extract(options: ExtractPageOptions & { format: 'text' | 'markdown' | 'html' }): Promise<string>;
  extract(options?: ExtractPageOptions & { format?: 'json' | 'structured' }): Promise<ExtractedDocument>;
  extract(options: ExtractPageOptions = {}): Promise<string | ExtractedDocument> {
    return this.action('extract', { options });
  }
  async screenshot(options: { fullPage?: boolean; selector?: string; type?: 'png' | 'jpeg'; quality?: number } = {}): Promise<ScreenshotResult> {
    const r = await this.action<Omit<ScreenshotResult, 'buffer'> & { data: string }>('screenshot', { options });
    const { data, ...meta } = r;
    return { ...meta, buffer: Buffer.from(data, 'base64') };
  }
  inspect(options: { limit?: number; includeHidden?: boolean } = {}): Promise<PageInspection> {
    return this.action('inspect', { options });
  }
  ariaSnapshot(options: { mode?: 'default' | 'ai'; depth?: number; selector?: string; timeout?: number } = {}): Promise<string> {
    return this.action('ariaSnapshot', { options });
  }
  async pdf(options: PdfOptions = {}): Promise<{ buffer: Buffer; bytes: number; url: string }> {
    const r = await this.action<{ bytes: number; url: string; data: string }>('pdf', { options });
    return { buffer: Buffer.from(r.data, 'base64'), bytes: r.bytes, url: r.url };
  }
  count(selector: string): Promise<number> {
    return this.action('count', { selector });
  }
  isVisible(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return this.action('isVisible', { selector, ...options });
  }
  isHidden(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return this.action('isHidden', { selector, ...options });
  }
  isEnabled(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return this.action('isEnabled', { selector, ...options });
  }
  isDisabled(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return this.action('isDisabled', { selector, ...options });
  }
  isEditable(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return this.action('isEditable', { selector, ...options });
  }
  isChecked(selector: string, options: QueryOptions = {}): Promise<boolean> {
    return this.action('isChecked', { selector, ...options });
  }
  inputValue(selector: string, options: QueryOptions = {}): Promise<string> {
    return this.action('inputValue', { selector, ...options });
  }
  innerText(selector: string, options: QueryOptions = {}): Promise<string> {
    return this.action('innerText', { selector, ...options });
  }
  innerHTML(selector: string, options: QueryOptions = {}): Promise<string> {
    return this.action('innerHTML', { selector, ...options });
  }
  getAttribute(selector: string, name: string, options: QueryOptions = {}): Promise<string | null> {
    return this.action('getAttribute', { selector, name, ...options });
  }
  allTextContents(selector: string): Promise<string[]> {
    return this.action('allTextContents', { selector });
  }
  clear(selector: string, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('clear', { selector, options });
  }
  setChecked(selector: string, checked: boolean, options: { timeout?: number } = {}): Promise<ActionResult> {
    return this.action('setChecked', { selector, checked, options });
  }
  async emulateMedia(options: MediaEmulation): Promise<void> {
    await this.action('emulateMedia', { options });
  }
  async setViewport(viewport: Viewport): Promise<void> {
    await this.action('setViewport', { width: viewport.width, height: viewport.height });
  }
  async close(): Promise<void> {
    if (this.closed) return;
    await this.client.request('DELETE', `v1/sessions/${encodeURIComponent(this.sessionId)}/pages/${encodeURIComponent(this.id)}`);
    this.closed = true;
    await this.onClose?.();
  }
}

/** A session living in a remote BashirWeb server. */
export class RemoteSession {
  constructor(
    private readonly client: RemoteClient,
    readonly id: string,
    readonly info: Record<string, unknown>,
  ) {}

  async newPage(url?: string): Promise<RemotePage> {
    const r = await this.client.request<{ pageId: string }>('POST', `v1/sessions/${encodeURIComponent(this.id)}/pages`, url ? { url } : {});
    return new RemotePage(this.client, this.id, r.pageId);
  }

  async destroy(): Promise<void> {
    await this.client.request('DELETE', `v1/sessions/${encodeURIComponent(this.id)}`);
  }
}
