import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createId } from '@bashirweb/core';
import * as pw from 'playwright-core';
import type {
  BoundingBox,
  BrowserAdapter,
  BrowserContextAdapter,
  BrowserEngineAdapter,
  ContextOptions,
  Cookie,
  DialogAdapter,
  DownloadAdapter,
  ElementState,
  EngineName,
  FrameAdapter,
  LaunchOptions,
  LocatorAdapter,
  PageAdapter,
  PageAdapterEvents,
  RequestInfo,
  ResponseInfo,
  RouteHandler,
  ScreenshotOptions,
  StorageState,
  Viewport,
  WaitUntil,
} from './types.js';

const requestIds = new WeakMap<pw.Request, string>();
function requestId(req: pw.Request): string {
  let id = requestIds.get(req);
  if (!id) {
    id = createId('req', 5);
    requestIds.set(req, id);
  }
  return id;
}

function toRequestInfo(req: pw.Request): RequestInfo {
  let frameUrl: string | null = null;
  try {
    frameUrl = req.frame().url();
  } catch {
    frameUrl = null; // service worker requests have no frame
  }
  return {
    id: requestId(req),
    url: req.url(),
    method: req.method(),
    resourceType: req.resourceType(),
    headers: req.headers(),
    isNavigation: req.isNavigationRequest(),
    frameUrl,
    redirectedFrom: req.redirectedFrom()?.url() ?? null,
    postDataSize: req.postDataBuffer()?.byteLength ?? 0,
  };
}

function toResponseInfo(res: pw.Response | null): ResponseInfo | null {
  if (!res) return null;
  const chain: string[] = [];
  let r: pw.Request | null = res.request().redirectedFrom();
  while (r) {
    chain.unshift(r.url());
    r = r.redirectedFrom();
  }
  return { url: res.url(), status: res.status(), statusText: res.statusText(), headers: res.headers(), redirectChain: chain };
}

class PlaywrightLocator implements LocatorAdapter {
  constructor(
    private readonly loc: pw.Locator,
    readonly selector: string,
  ) {}
  count(): Promise<number> {
    return this.loc.count();
  }
  nth(index: number): LocatorAdapter {
    return new PlaywrightLocator(this.loc.nth(index), `${this.selector} >> nth=${index}`);
  }
  click(options?: Parameters<LocatorAdapter['click']>[0]): Promise<void> {
    return this.loc.click(options);
  }
  dblclick(options?: { timeout?: number }): Promise<void> {
    return this.loc.dblclick(options);
  }
  hover(options?: { timeout?: number }): Promise<void> {
    return this.loc.hover(options);
  }
  tap(options?: { timeout?: number }): Promise<void> {
    return this.loc.tap(options);
  }
  focus(options?: { timeout?: number }): Promise<void> {
    return this.loc.focus(options);
  }
  fill(value: string, options?: { timeout?: number }): Promise<void> {
    return this.loc.fill(value, options);
  }
  type(text: string, options?: { delay?: number; timeout?: number }): Promise<void> {
    return this.loc.pressSequentially(text, options);
  }
  press(key: string, options?: { timeout?: number }): Promise<void> {
    return this.loc.press(key, options);
  }
  check(options?: { timeout?: number }): Promise<void> {
    return this.loc.check(options);
  }
  uncheck(options?: { timeout?: number }): Promise<void> {
    return this.loc.uncheck(options);
  }
  selectOption(values: Array<{ value?: string; label?: string; index?: number }>, options?: { timeout?: number }): Promise<string[]> {
    return this.loc.selectOption(values, options);
  }
  setInputFiles(files: string[], options?: { timeout?: number }): Promise<void> {
    return this.loc.setInputFiles(files, options);
  }
  dragTo(target: LocatorAdapter, options?: { timeout?: number }): Promise<void> {
    if (!(target instanceof PlaywrightLocator)) throw new TypeError('dragTo target must come from the same adapter');
    return this.loc.dragTo(target.loc, options);
  }
  scrollIntoView(options?: { timeout?: number }): Promise<void> {
    return this.loc.scrollIntoViewIfNeeded(options);
  }
  boundingBox(options?: { timeout?: number }): Promise<BoundingBox | null> {
    return this.loc.boundingBox(options);
  }
  screenshot(options?: { type?: 'png' | 'jpeg'; timeout?: number }): Promise<Buffer> {
    return this.loc.screenshot(options);
  }
  textContent(options?: { timeout?: number }): Promise<string | null> {
    return this.loc.textContent(options);
  }
  innerText(options?: { timeout?: number }): Promise<string> {
    return this.loc.innerText(options);
  }
  inputValue(options?: { timeout?: number }): Promise<string> {
    return this.loc.inputValue(options);
  }
  getAttribute(name: string, options?: { timeout?: number }): Promise<string | null> {
    return this.loc.getAttribute(name, options);
  }
  async state(): Promise<ElementState> {
    const count = await this.loc.count();
    if (count === 0) return { attached: false, visible: false, enabled: false, editable: false, checked: null };
    const first = this.loc.first();
    const [visible, enabled, editable] = await Promise.all([first.isVisible(), first.isEnabled().catch(() => false), first.isEditable().catch(() => false)]);
    const checked = await first.isChecked({ timeout: 500 }).catch(() => null);
    return { attached: true, visible, enabled, editable, checked };
  }
  waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void> {
    return this.loc.waitFor(options);
  }
  evaluate<R, A>(fn: (element: Element, arg: A) => R | Promise<R>, arg: A): Promise<R> {
    return this.loc.evaluate(portableFunction(fn, ['element', 'arg']) as never, arg) as Promise<R>;
  }
}

const frameIds = new WeakMap<pw.Frame, string>();
class PlaywrightFrame implements FrameAdapter {
  readonly id: string;
  constructor(private readonly frame: pw.Frame) {
    let id = frameIds.get(frame);
    if (!id) {
      id = createId('frame', 4);
      frameIds.set(frame, id);
    }
    this.id = id;
  }
  name(): string {
    return this.frame.name();
  }
  url(): string {
    return this.frame.url();
  }
  isMain(): boolean {
    return this.frame.parentFrame() === null;
  }
  isDetached(): boolean {
    return this.frame.isDetached();
  }
  parent(): FrameAdapter | null {
    const p = this.frame.parentFrame();
    return p ? new PlaywrightFrame(p) : null;
  }
  locator(selector: string): LocatorAdapter {
    return new PlaywrightLocator(this.frame.locator(selector), selector);
  }
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> {
    return this.frame.evaluate(portableFunction(fn, ['arg']) as never, arg) as Promise<R>;
  }
  content(): Promise<string> {
    return this.frame.content();
  }
  title(): Promise<string> {
    return this.frame.title();
  }
}

class PlaywrightDownload implements DownloadAdapter {
  constructor(private readonly d: pw.Download) {}
  url(): string {
    return this.d.url();
  }
  suggestedFilename(): string {
    return this.d.suggestedFilename();
  }
  saveAs(path: string): Promise<void> {
    return this.d.saveAs(path);
  }
  failure(): Promise<string | null> {
    return this.d.failure();
  }
  cancel(): Promise<void> {
    return this.d.cancel();
  }
  delete(): Promise<void> {
    return this.d.delete();
  }
}

function wrapDialog(d: pw.Dialog): DialogAdapter {
  return {
    type: d.type() as DialogAdapter['type'],
    message: d.message(),
    defaultValue: d.defaultValue(),
    accept: (text?: string) => d.accept(text),
    dismiss: () => d.dismiss(),
  };
}

async function applyRoute(route: pw.Route, handler: RouteHandler): Promise<void> {
  const decision = await handler(toRequestInfo(route.request()));
  if (decision.action === 'continue') await route.fallback();
  else if (decision.action === 'abort') await route.abort(decision.errorCode ?? 'blockedbyclient');
  else await route.fulfill({ status: decision.status, body: decision.body, contentType: decision.contentType ?? 'text/plain' });
}

const pageWrappers = new WeakMap<pw.Page, PlaywrightPage>();

class PlaywrightPage implements PageAdapter {
  readonly id = createId('pwpage', 5);
  private routeHandler: ((route: pw.Route) => Promise<void>) | undefined;

  static wrap(page: pw.Page): PlaywrightPage {
    let w = pageWrappers.get(page);
    if (!w) {
      w = new PlaywrightPage(page);
      pageWrappers.set(page, w);
    }
    return w;
  }

  private constructor(readonly raw: pw.Page) {}

  mainFrame(): FrameAdapter {
    return new PlaywrightFrame(this.raw.mainFrame());
  }
  frames(): FrameAdapter[] {
    return this.raw.frames().map((f) => new PlaywrightFrame(f));
  }
  url(): string {
    return this.raw.url();
  }
  title(): Promise<string> {
    return this.raw.title();
  }
  content(): Promise<string> {
    return this.raw.content();
  }
  setContent(html: string, options?: { waitUntil?: WaitUntil; timeout?: number }): Promise<void> {
    return this.raw.setContent(html, options);
  }
  async goto(url: string, options?: { waitUntil?: WaitUntil; timeout?: number; referer?: string }): Promise<ResponseInfo | null> {
    return toResponseInfo(await this.raw.goto(url, options));
  }
  async reload(options?: { waitUntil?: WaitUntil; timeout?: number }): Promise<ResponseInfo | null> {
    return toResponseInfo(await this.raw.reload(options));
  }
  async goBack(options?: { waitUntil?: WaitUntil; timeout?: number }): Promise<ResponseInfo | null> {
    return toResponseInfo(await this.raw.goBack(options));
  }
  async goForward(options?: { waitUntil?: WaitUntil; timeout?: number }): Promise<ResponseInfo | null> {
    return toResponseInfo(await this.raw.goForward(options));
  }
  waitForLoadState(state: 'load' | 'domcontentloaded' | 'networkidle', options?: { timeout?: number }): Promise<void> {
    return this.raw.waitForLoadState(state, options);
  }
  waitForURL(predicate: (url: string) => boolean, options?: { timeout?: number }): Promise<void> {
    return this.raw.waitForURL((u) => predicate(u.toString()), { ...options, waitUntil: 'commit' });
  }
  waitForTimeout(ms: number): Promise<void> {
    return this.raw.waitForTimeout(ms);
  }
  async waitForFunction<A>(fn: (arg: A) => unknown, arg: A, options?: { timeout?: number; polling?: number }): Promise<void> {
    await this.raw.waitForFunction(portableFunction(fn, ['arg']) as never, arg, options);
  }
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> {
    return this.raw.evaluate(portableFunction(fn, ['arg']) as never, arg) as Promise<R>;
  }
  locator(selector: string): LocatorAdapter {
    return new PlaywrightLocator(this.raw.locator(selector), selector);
  }
  screenshot(options?: ScreenshotOptions): Promise<Buffer> {
    return this.raw.screenshot(options);
  }
  viewport(): Viewport | null {
    return this.raw.viewportSize();
  }
  setViewport(viewport: Viewport): Promise<void> {
    return this.raw.setViewportSize(viewport);
  }
  get mouse(): PageAdapter['mouse'] {
    const m = this.raw.mouse;
    return {
      move: (x, y, o) => m.move(x, y, o),
      click: (x, y, o) => m.click(x, y, o),
      down: (o) => m.down(o),
      up: (o) => m.up(o),
      wheel: (dx, dy) => m.wheel(dx, dy),
    };
  }
  get keyboard(): PageAdapter['keyboard'] {
    const k = this.raw.keyboard;
    return {
      press: (key, o) => k.press(key, o),
      type: (text, o) => k.type(text, o),
      down: (key) => k.down(key),
      up: (key) => k.up(key),
      insertText: (text) => k.insertText(text),
    };
  }
  get touchscreen(): PageAdapter['touchscreen'] {
    return { tap: (x, y) => this.raw.touchscreen.tap(x, y) };
  }
  async route(handler: RouteHandler): Promise<void> {
    await this.unroute();
    this.routeHandler = (route) => applyRoute(route, handler);
    await this.raw.route('**/*', this.routeHandler);
  }
  async unroute(): Promise<void> {
    if (this.routeHandler) {
      await this.raw.unroute('**/*', this.routeHandler);
      this.routeHandler = undefined;
    }
  }
  async routeWebSockets(handler: (url: string) => Promise<boolean>): Promise<void> {
    await this.raw.routeWebSocket(/.*/, async (ws) => {
      let allowed = false;
      try {
        allowed = await handler(ws.url());
      } catch {
        allowed = false;
      }
      if (allowed) ws.connectToServer();
      else await ws.close({ code: 1008, reason: 'Blocked by network policy' }).catch(() => undefined);
    });
  }
  bringToFront(): Promise<void> {
    return this.raw.bringToFront();
  }
  setDefaultTimeout(ms: number): void {
    this.raw.setDefaultTimeout(ms);
    this.raw.setDefaultNavigationTimeout(ms);
  }
  close(): Promise<void> {
    return this.raw.close();
  }
  isClosed(): boolean {
    return this.raw.isClosed();
  }
  on<K extends keyof PageAdapterEvents>(event: K, listener: (payload: PageAdapterEvents[K]) => void): () => void {
    const emit = listener as (payload: unknown) => void;
    let raw: (...args: never[]) => void;
    let name: string = event;
    switch (event) {
      case 'request':
        raw = ((r: pw.Request) => emit(toRequestInfo(r))) as never;
        break;
      case 'response':
        raw = ((r: pw.Response) => {
          const t = r.request().timing();
          emit({
            requestId: requestId(r.request()),
            url: r.url(),
            status: r.status(),
            statusText: r.statusText(),
            headers: r.headers(),
            fromServiceWorker: r.fromServiceWorker(),
            timing: { responseStart: t.responseStart, responseEnd: t.responseEnd },
            remoteAddress: null,
          });
        }) as never;
        break;
      case 'requestfailed':
        raw = ((r: pw.Request) => emit({ requestId: requestId(r), url: r.url(), errorText: r.failure()?.errorText ?? 'unknown' })) as never;
        break;
      case 'requestfinished':
        raw = ((r: pw.Request) => emit({ requestId: requestId(r), url: r.url() })) as never;
        break;
      case 'framenavigated':
        raw = ((f: pw.Frame) => emit({ url: f.url(), isMainFrame: f.parentFrame() === null })) as never;
        break;
      case 'dialog':
        raw = ((d: pw.Dialog) => emit(wrapDialog(d))) as never;
        break;
      case 'download':
        raw = ((d: pw.Download) => emit(new PlaywrightDownload(d))) as never;
        break;
      case 'popup':
        raw = ((p: pw.Page) => emit(PlaywrightPage.wrap(p))) as never;
        break;
      case 'console':
        raw = ((m: pw.ConsoleMessage) => {
          const loc = m.location();
          emit({ type: m.type(), text: m.text(), location: loc.url ? `${loc.url}:${loc.lineNumber}` : null });
        }) as never;
        break;
      case 'pageerror':
        raw = ((e: Error) => emit({ message: e.message })) as never;
        break;
      default:
        name = event;
        raw = (() => emit({})) as never;
    }
    this.raw.on(name as 'close', raw as () => void);
    return () => {
      this.raw.off(name as 'close', raw as () => void);
    };
  }
}

const contextWrappers = new WeakMap<pw.BrowserContext, PlaywrightContext>();

class PlaywrightContext implements BrowserContextAdapter {
  readonly id = createId('pwctx', 5);
  static wrap(ctx: pw.BrowserContext): PlaywrightContext {
    let w = contextWrappers.get(ctx);
    if (!w) {
      w = new PlaywrightContext(ctx);
      contextWrappers.set(ctx, w);
    }
    return w;
  }
  private constructor(readonly raw: pw.BrowserContext) {}
  async newPage(): Promise<PageAdapter> {
    return PlaywrightPage.wrap(await this.raw.newPage());
  }
  pages(): PageAdapter[] {
    return this.raw.pages().map((p) => PlaywrightPage.wrap(p));
  }
  async cookies(urls?: string[]): Promise<Cookie[]> {
    return (await this.raw.cookies(urls)) as Cookie[];
  }
  addCookies(cookies: Array<Partial<Cookie> & { name: string; value: string; url?: string }>): Promise<void> {
    return this.raw.addCookies(cookies as Parameters<pw.BrowserContext['addCookies']>[0]);
  }
  clearCookies(): Promise<void> {
    return this.raw.clearCookies();
  }
  async storageState(): Promise<StorageState> {
    return (await this.raw.storageState()) as StorageState;
  }
  grantPermissions(permissions: string[], origin?: string): Promise<void> {
    return this.raw.grantPermissions(permissions, origin ? { origin } : undefined);
  }
  setOffline(offline: boolean): Promise<void> {
    return this.raw.setOffline(offline);
  }
  async route(handler: RouteHandler): Promise<void> {
    await this.raw.route('**/*', (route) => applyRoute(route, handler));
  }
  onPage(listener: (page: PageAdapter) => void): () => void {
    const raw = (p: pw.Page) => listener(PlaywrightPage.wrap(p));
    this.raw.on('page', raw);
    return () => this.raw.off('page', raw);
  }
  close(): Promise<void> {
    return this.raw.close();
  }
}

class PlaywrightBrowser implements BrowserAdapter {
  readonly id = createId('pwbrowser', 5);
  constructor(
    private readonly raw: pw.Browser,
    readonly engine: EngineName,
    private readonly processId: number | null,
  ) {}
  version(): string {
    return this.raw.version();
  }
  isConnected(): boolean {
    return this.raw.isConnected();
  }
  async newContext(options: ContextOptions = {}): Promise<BrowserContextAdapter> {
    const opts: pw.BrowserContextOptions = { ...options } as pw.BrowserContextOptions;
    return PlaywrightContext.wrap(await this.raw.newContext(opts));
  }
  contexts(): BrowserContextAdapter[] {
    return this.raw.contexts().map((c) => PlaywrightContext.wrap(c));
  }
  onDisconnected(listener: () => void): () => void {
    this.raw.on('disconnected', listener);
    return () => this.raw.off('disconnected', listener);
  }
  close(): Promise<void> {
    return this.raw.close();
  }
  pid(): number | null {
    return this.processId;
  }
}

function engineType(engine: EngineName): pw.BrowserType {
  switch (engine) {
    case 'chromium':
      return pw.chromium;
    case 'firefox':
      return pw.firefox;
    case 'webkit':
      return pw.webkit;
  }
}

/** Playwright implementation of the engine adapter (Chromium, Firefox, WebKit). */

/** Path to the bundled playwright-core CLI (used by `bashirweb browser install`). */
export function playwrightCliPath(): string {
  const req = createRequire(import.meta.url);
  return join(dirname(req.resolve('playwright-core/package.json')), 'cli.js');
}

/**
 * Makes a function safe to serialize into the page.
 *
 * Bundlers that preserve function names (esbuild/tsx/vite with `keepNames`) rewrite nested
 * functions as `__name(fn, "name")`, referencing a helper that only exists in the bundle.
 * Playwright serializes functions with `toString()`, so the helper would be undefined in the
 * page. When that helper appears in the source we rebuild the function in Node with a local
 * no-op `__name`. Evaluation still happens over the protocol, so page CSP is unaffected.
 */
const portableCache = new WeakMap<object, unknown>();
export function portableFunction<F extends (...args: never[]) => unknown>(fn: F, params: string[]): F {
  const cached = portableCache.get(fn);
  if (cached) return cached as F;
  let out: F = fn;
  const src = Function.prototype.toString.call(fn);
  if (src.includes('__name')) {
    try {
      out = new Function(...params, `const __name = (target) => target;\nreturn (${src})(${params.join(', ')});`) as F;
    } catch {
      out = fn; // e.g. method shorthand that is not a standalone expression; leave untouched
    }
  }
  portableCache.set(fn, out);
  return out;
}

export class PlaywrightEngineAdapter implements BrowserEngineAdapter {
  readonly name = 'playwright';
  readonly supportedEngines = ['chromium', 'firefox', 'webkit'] as const;

  async launch(options: LaunchOptions): Promise<BrowserAdapter> {
    const type = engineType(options.engine);
    const launchOptions: pw.LaunchOptions = {
      headless: options.headless,
      args: options.args ?? [],
      slowMo: options.slowMo ?? 0,
      timeout: options.timeout ?? 30_000,
    };
    if (options.executablePath) launchOptions.executablePath = options.executablePath;
    if (options.channel) launchOptions.channel = options.channel;
    if (options.proxy) launchOptions.proxy = options.proxy;
    if (options.env) launchOptions.env = options.env as Record<string, string>;
    if (options.downloadsPath) launchOptions.downloadsPath = options.downloadsPath;
    if (options.engine === 'firefox' && options.proxy) {
      // Firefox bypasses proxies for localhost unless hijacking is allowed; required for policy enforcement.
      launchOptions.firefoxUserPrefs = { 'network.proxy.allow_hijacking_localhost': true };
    }
    if (options.engine === 'chromium' && process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
      // Chromium refuses to run its sandbox as root (common in containers).
      launchOptions.chromiumSandbox = false;
    }
    const browser = await type.launch(launchOptions);
    return new PlaywrightBrowser(browser, options.engine, null);
  }

  async connect(endpoint: string, options: { engine: EngineName; timeout?: number; headers?: Record<string, string> }): Promise<BrowserAdapter> {
    const type = engineType(options.engine);
    const browser =
      options.engine === 'chromium' && /^https?:/.test(endpoint)
        ? await type.connectOverCDP(endpoint, { timeout: options.timeout ?? 30_000, headers: options.headers ?? {} })
        : await type.connect(endpoint, { timeout: options.timeout ?? 30_000, headers: options.headers ?? {} });
    return new PlaywrightBrowser(browser, options.engine, null);
  }

  executablePath(engine: EngineName): string | null {
    try {
      const p = engineType(engine).executablePath();
      return p && existsSync(p) ? p : null;
    } catch {
      return null;
    }
  }
}
