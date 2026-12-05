import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createId } from '@dream_engine/core';
import * as pw from 'playwright-core';
import type {
  ApiRequestAdapter,
  AriaSnapshotOptions,
  BoundingBox,
  BrowserAdapter,
  ClockAdapter,
  CoverageAdapter,
  DeviceDescriptor,
  FileChooserAdapter,
  Geolocation,
  HarReplayOptions,
  HarStartOptions,
  MediaEmulation,
  MockWebSocketConnection,
  PdfOptions,
  ScreencastOptions,
  TracingStartOptions,
  VideoAdapter,
  WebSocketAdapter,
  BrowserContextAdapter,
  BrowserEngineAdapter,
  ContextOptions,
  Cookie,
  CookieFilter,
  HttpCredentials,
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
  RouteDecision,
  RouteHandler,
  ScreenshotOptions,
  StorageState,
  StorageStateOptions,
  WebStorageAdapter,
  CredentialsAdapter,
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

function toPwShot<T extends Omit<ScreenshotOptions, 'fullPage' | 'clip'>>(options: T | undefined): (Omit<T, 'mask'> & { mask?: pw.Locator[] }) | undefined {
  if (!options) return undefined;
  const { mask, ...rest } = options;
  // Output paths are written by BashirWeb after confinement, never by the engine directly.
  delete (rest as { path?: unknown }).path;
  if (!mask?.length) return rest;
  return {
    ...rest,
    mask: mask.map((m) => {
      if (!(m instanceof PlaywrightLocator)) throw new TypeError('mask locators must come from the same adapter');
      return m.raw;
    }),
  };
}

function postDataText(req: pw.Request): string | null {
  try {
    return req.postData();
  } catch {
    return null; // binary body
  }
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
  /** The underlying Playwright locator (adapter-internal). */
  get raw(): pw.Locator {
    return this.loc;
  }
  screenshot(options?: Omit<ScreenshotOptions, 'fullPage' | 'clip'>): Promise<Buffer> {
    return this.loc.screenshot(toPwShot(options));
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
  is(state: 'visible' | 'hidden' | 'enabled' | 'disabled' | 'editable' | 'checked', options?: { timeout?: number }): Promise<boolean> {
    switch (state) {
      case 'visible':
        return this.loc.isVisible();
      case 'hidden':
        return this.loc.isHidden();
      case 'enabled':
        return this.loc.isEnabled(options);
      case 'disabled':
        return this.loc.isDisabled(options);
      case 'editable':
        return this.loc.isEditable(options);
      case 'checked':
        return this.loc.isChecked(options);
    }
  }
  waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void> {
    return this.loc.waitFor(options);
  }
  evaluate<R, A>(fn: (element: Element, arg: A) => R | Promise<R>, arg: A): Promise<R> {
    return this.loc.evaluate(portableFunction(fn, ['element', 'arg']) as never, arg) as Promise<R>;
  }
  evaluateAll<R, A>(fn: (elements: Element[], arg: A) => R | Promise<R>, arg: A): Promise<R> {
    return this.loc.evaluateAll(portableFunction(fn, ['elements', 'arg']) as never, arg) as Promise<R>;
  }
  locator(selector: string): LocatorAdapter {
    return new PlaywrightLocator(this.loc.locator(selector), `${this.selector} >> ${selector}`);
  }
  clear(options?: { timeout?: number }): Promise<void> {
    return this.loc.clear(options);
  }
  pressSequentially(text: string, options?: { delay?: number; timeout?: number }): Promise<void> {
    return this.loc.pressSequentially(text, options);
  }
  selectText(options?: { timeout?: number }): Promise<void> {
    return this.loc.selectText(options);
  }
  setChecked(checked: boolean, options?: { timeout?: number }): Promise<void> {
    return this.loc.setChecked(checked, options);
  }
  blur(options?: { timeout?: number }): Promise<void> {
    return this.loc.blur(options);
  }
  dispatchEvent(type: string, eventInit?: Record<string, unknown>, options?: { timeout?: number }): Promise<void> {
    return this.loc.dispatchEvent(type, eventInit, options);
  }
  async highlight(): Promise<void> {
    await this.loc.highlight();
  }
  innerHTML(options?: { timeout?: number }): Promise<string> {
    return this.loc.innerHTML(options);
  }
  allInnerTexts(): Promise<string[]> {
    return this.loc.allInnerTexts();
  }
  allTextContents(): Promise<string[]> {
    return this.loc.allTextContents();
  }
  ariaSnapshot(options?: { timeout?: number }): Promise<string> {
    return this.loc.ariaSnapshot(options);
  }
  async drop(payload: { files?: string[]; data?: Record<string, string> }, options?: { timeout?: number }): Promise<void> {
    const p: Parameters<pw.Locator['drop']>[0] = {};
    if (payload.files) p.files = payload.files;
    if (payload.data) p.data = payload.data;
    await this.loc.drop(p, options);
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
  children(): FrameAdapter[] {
    return this.frame.childFrames().map((f) => new PlaywrightFrame(f));
  }
  waitForLoadState(state: 'load' | 'domcontentloaded' | 'networkidle', options?: { timeout?: number }): Promise<void> {
    return this.frame.waitForLoadState(state, options);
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
  const req = route.request();
  let decision: RouteDecision;
  try {
    decision = await handler({ ...toRequestInfo(req), postData: postDataText(req) });
  } catch {
    // A failing handler (policy check, user mock) must neither hang the request nor let it through.
    await route.abort('failed').catch(() => undefined);
    return;
  }
  if (decision.action === 'continue') {
    // Overrides can change headers, method and body, never the URL: the policy already approved it.
    const o = decision.overrides;
    if (o && (o.headers || o.method || o.postData !== undefined)) {
      const fb: Parameters<pw.Route['fallback']>[0] = {};
      if (o.headers) fb.headers = o.headers;
      if (o.method) fb.method = o.method;
      if (o.postData !== undefined) fb.postData = o.postData;
      await route.fallback(fb);
    } else await route.fallback();
  } else if (decision.action === 'abort') await route.abort(decision.errorCode ?? 'blockedbyclient');
  else {
    const f: Parameters<pw.Route['fulfill']>[0] = { status: decision.status, body: decision.body, contentType: decision.contentType ?? 'text/plain' };
    if (decision.headers) f.headers = decision.headers;
    await route.fulfill(f);
  }
}

function toMockConnection(ws: pw.WebSocketRoute): MockWebSocketConnection {
  return {
    url: ws.url(),
    send: (message) => ws.send(message),
    close: (options) => ws.close(options),
    onMessage: (handler) => ws.onMessage(handler),
    onClose: (handler) => ws.onClose(handler),
  };
}

function wrapWebSocket(ws: pw.WebSocket): WebSocketAdapter {
  return {
    url: () => ws.url(),
    isClosed: () => ws.isClosed(),
    on: ((event: string, listener: (arg?: unknown) => void) => {
      if (event === 'framesent') ws.on('framesent', (f) => listener({ payload: f.payload }));
      else if (event === 'framereceived') ws.on('framereceived', (f) => listener({ payload: f.payload }));
      else if (event === 'close') ws.on('close', () => listener());
      else if (event === 'socketerror') ws.on('socketerror', (e: string) => listener(e));
    }) as WebSocketAdapter['on'],
  };
}

function wrapFileChooser(fc: pw.FileChooser): FileChooserAdapter {
  return { isMultiple: () => fc.isMultiple(), setFiles: (files, options) => fc.setFiles(files, options) };
}

const pageWrappers = new WeakMap<pw.Page, PlaywrightPage>();

/** Engines of persistent contexts, whose `browser()` may be null. */
const persistentEngines = new WeakMap<pw.BrowserContext, EngineName>();

function engineOfContext(ctx: pw.BrowserContext): string | null {
  return ctx.browser()?.browserType().name() ?? persistentEngines.get(ctx) ?? null;
}

class PlaywrightPage implements PageAdapter {
  readonly id = createId('pwpage', 5);
  private routeHandler: ((route: pw.Route) => Promise<void>) | undefined;
  private wsRouted = false;
  private wsPolicy: ((url: string) => Promise<boolean>) | null = null;
  private readonly wsMocks: Array<{ match: (url: string) => boolean; handler: (ws: MockWebSocketConnection) => void }> = [];
  private readonly locatorHandlers = new Map<string, pw.Locator>();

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
    return this.raw.screenshot(toPwShot(options));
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
      dblclick: (x, y, o) => m.dblclick(x, y, o),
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
  webStorage(kind: 'local' | 'session'): WebStorageAdapter {
    const s = kind === 'local' ? this.raw.localStorage : this.raw.sessionStorage;
    return {
      getItem: (name) => s.getItem(name),
      setItem: (name, value) => s.setItem(name, value),
      removeItem: (name) => s.removeItem(name),
      clear: () => s.clear(),
      items: async () => (await s.items()).map((i) => ({ name: i.name, value: i.value })),
    };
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
  /** One catch-all WebSocket route per page: user mocks (newest first), then the policy, then the network. */
  private async ensureWebSocketRoute(): Promise<void> {
    if (this.wsRouted) return;
    this.wsRouted = true;
    await this.raw.routeWebSocket(/.*/, async (ws) => {
      const url = ws.url();
      for (let i = this.wsMocks.length - 1; i >= 0; i--) {
        const m = this.wsMocks[i]!;
        if (m.match(url)) {
          m.handler(toMockConnection(ws));
          return; // mocked: never reaches the network
        }
      }
      let allowed = true;
      if (this.wsPolicy) {
        try {
          allowed = await this.wsPolicy(url);
        } catch {
          allowed = false;
        }
      }
      if (allowed) ws.connectToServer();
      else await ws.close({ code: 1008, reason: 'Blocked by network policy' }).catch(() => undefined);
    });
  }
  async routeWebSockets(handler: (url: string) => Promise<boolean>): Promise<void> {
    this.wsPolicy = handler;
    await this.ensureWebSocketRoute();
  }
  async mockWebSocket(match: (url: string) => boolean, handler: (ws: MockWebSocketConnection) => void): Promise<() => Promise<void>> {
    const entry = { match, handler };
    this.wsMocks.push(entry);
    await this.ensureWebSocketRoute();
    return async () => {
      const i = this.wsMocks.indexOf(entry);
      if (i >= 0) this.wsMocks.splice(i, 1);
    };
  }
  pdf(options: PdfOptions = {}): Promise<Buffer> {
    return this.raw.pdf(options as Parameters<pw.Page['pdf']>[0]);
  }
  emulateMedia(options: MediaEmulation): Promise<void> {
    return this.raw.emulateMedia(options);
  }
  ariaSnapshot(options: AriaSnapshotOptions = {}): Promise<string> {
    return this.raw.ariaSnapshot(options);
  }
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void> {
    return this.raw.setExtraHTTPHeaders(headers);
  }
  async addInitScript(script: string): Promise<void> {
    await this.raw.addInitScript(script);
  }
  async addScriptTag(options: { content?: string; url?: string; type?: string }): Promise<void> {
    await this.raw.addScriptTag(options);
  }
  async addStyleTag(options: { content?: string; url?: string }): Promise<void> {
    await this.raw.addStyleTag(options);
  }
  async exposeFunction(name: string, fn: (...args: unknown[]) => unknown): Promise<void> {
    await this.raw.exposeFunction(name, fn);
  }
  get clock(): ClockAdapter {
    const c = this.raw.clock;
    return {
      install: (o) => c.install(o),
      fastForward: (t) => c.fastForward(t),
      runFor: (t) => c.runFor(t),
      pauseAt: (t) => c.pauseAt(t),
      resume: () => c.resume(),
      setFixedTime: (t) => c.setFixedTime(t),
      setSystemTime: (t) => c.setSystemTime(t),
    };
  }
  video(): VideoAdapter | null {
    const v = this.raw.video();
    return v ? { path: () => v.path(), saveAs: (p) => v.saveAs(p), delete: () => v.delete() } : null;
  }
  async startScreencast(options: ScreencastOptions): Promise<void> {
    const o: Parameters<pw.Page['screencast']['start']>[0] = {};
    if (options.path) o.path = options.path;
    if (options.onFrame) o.onFrame = options.onFrame;
    if (options.size) o.size = options.size;
    if (options.quality !== undefined) o.quality = options.quality;
    if (options.fps !== undefined) o.fps = options.fps;
    await this.raw.screencast.start(o);
  }
  stopScreencast(): Promise<void> {
    return this.raw.screencast.stop();
  }
  get coverage(): CoverageAdapter | null {
    // Playwright exposes `coverage` on every page but only Chromium implements it.
    const cov = this.raw.coverage;
    if (!cov || engineOfContext(this.raw.context()) !== 'chromium') return null;
    return {
      startJSCoverage: (o) => cov.startJSCoverage(o),
      stopJSCoverage: async () =>
        (await cov.stopJSCoverage()).map((e) => ({
          url: e.url,
          scriptId: e.scriptId,
          ...(e.source !== undefined ? { source: e.source } : {}),
          functions: e.functions,
        })),
      startCSSCoverage: (o) => cov.startCSSCoverage(o),
      stopCSSCoverage: async () =>
        (await cov.stopCSSCoverage()).map((e) => ({ url: e.url, ...(e.text !== undefined ? { text: e.text } : {}), ranges: e.ranges })),
    };
  }
  workers(): Array<{ url: string }> {
    return this.raw.workers().map((w) => ({ url: w.url() }));
  }
  async addLocatorHandler(selector: string, handler: () => Promise<void>, options: { times?: number; noWaitAfter?: boolean } = {}): Promise<void> {
    const loc = this.raw.locator(selector);
    this.locatorHandlers.set(selector, loc);
    await this.raw.addLocatorHandler(loc, () => handler(), options);
  }
  async removeLocatorHandler(selector: string): Promise<void> {
    const loc = this.locatorHandlers.get(selector);
    if (!loc) return;
    this.locatorHandlers.delete(selector);
    await this.raw.removeLocatorHandler(loc);
  }
  async routeFromHAR(path: string, options: HarReplayOptions = {}): Promise<void> {
    await this.raw.routeFromHAR(path, harReplayOptions(options));
  }
  requestGC(): Promise<void> {
    return this.raw.requestGC();
  }
  pause(): Promise<void> {
    return this.raw.pause();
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
            body: () => r.body(),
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
        raw = ((f: pw.Frame) => emit({ url: f.url(), isMainFrame: f.parentFrame() === null, frame: new PlaywrightFrame(f) })) as never;
        break;
      case 'frameattached':
      case 'framedetached':
        raw = ((f: pw.Frame) => emit({ frame: new PlaywrightFrame(f) })) as never;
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
      case 'websocket':
        raw = ((ws: pw.WebSocket) => emit(wrapWebSocket(ws))) as never;
        break;
      case 'filechooser':
        raw = ((fc: pw.FileChooser) => emit(wrapFileChooser(fc))) as never;
        break;
      case 'worker':
        raw = ((w: pw.Worker) => emit({ url: w.url() })) as never;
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
  clearCookies(filter?: CookieFilter): Promise<void> {
    return this.raw.clearCookies(filter);
  }
  setHTTPCredentials(credentials: HttpCredentials | null): Promise<void> {
    return this.raw.setHTTPCredentials(credentials as never);
  }
  get credentials(): CredentialsAdapter {
    const c = this.raw.credentials;
    return {
      install: () => c.install(),
      create: (rpId, options) => c.create(rpId, options),
      get: (filter) => c.get(filter),
      delete: (id) => c.delete(id),
    };
  }
  serviceWorkers(): Array<{ url: string }> {
    return this.raw.serviceWorkers().map((w) => ({ url: w.url() }));
  }
  onServiceWorker(listener: (worker: { url: string }) => void): () => void {
    const raw = (w: pw.Worker) => listener({ url: w.url() });
    this.raw.on('serviceworker', raw);
    return () => this.raw.off('serviceworker', raw);
  }
  async storageState(options: StorageStateOptions = {}): Promise<StorageState> {
    return (await this.raw.storageState(options.indexedDB ? { indexedDB: true } : {})) as StorageState;
  }
  grantPermissions(permissions: string[], origin?: string): Promise<void> {
    return this.raw.grantPermissions(permissions, origin ? { origin } : undefined);
  }
  setOffline(offline: boolean): Promise<void> {
    return this.raw.setOffline(offline);
  }
  clearPermissions(): Promise<void> {
    return this.raw.clearPermissions();
  }
  setGeolocation(geolocation: Geolocation | null): Promise<void> {
    return this.raw.setGeolocation(geolocation);
  }
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void> {
    return this.raw.setExtraHTTPHeaders(headers);
  }
  setStorageState(state: StorageState): Promise<void> {
    return this.raw.setStorageState(state as Parameters<pw.BrowserContext['setStorageState']>[0]);
  }
  async addInitScript(script: string): Promise<void> {
    await this.raw.addInitScript(script);
  }
  async exposeFunction(name: string, fn: (...args: unknown[]) => unknown): Promise<void> {
    await this.raw.exposeFunction(name, fn);
  }
  async routeFromHAR(path: string, options: HarReplayOptions = {}): Promise<void> {
    await this.raw.routeFromHAR(path, harReplayOptions(options));
  }
  get tracing(): BrowserContextAdapter['tracing'] {
    const t = this.raw.tracing;
    return {
      start: async (o?: TracingStartOptions) => {
        await t.start(o);
      },
      startChunk: async (o) => {
        await t.startChunk(o);
      },
      stopChunk: (path) => t.stopChunk(path ? { path } : undefined),
      stop: (path) => t.stop(path ? { path } : undefined),
      group: async (name) => {
        await t.group(name);
      },
      groupEnd: () => t.groupEnd(),
      startHar: async (path: string, o: HarStartOptions = {}) => {
        await t.startHar(path, o);
      },
      stopHar: () => t.stopHar(),
    };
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

function harReplayOptions(options: HarReplayOptions): Parameters<pw.Page['routeFromHAR']>[1] {
  const o: NonNullable<Parameters<pw.Page['routeFromHAR']>[1]> = { notFound: options.notFound ?? 'abort' };
  if (options.url !== undefined) o.url = options.url;
  if (options.update) o.update = true;
  return o;
}

class PlaywrightBrowser implements BrowserAdapter {
  readonly id = createId('pwbrowser', 5);
  constructor(
    private readonly raw: pw.Browser,
    readonly engine: EngineName,
    private readonly processId: number | null,
  ) {}
  get performanceTracing(): BrowserAdapter['performanceTracing'] {
    if (this.engine !== 'chromium') return null;
    return {
      start: (page, options = {}) => this.raw.startTracing(page ? (page as PlaywrightPage).raw : undefined, options),
      stop: () => this.raw.stopTracing(),
    };
  }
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

function screenOf(d: object): { screen?: { width: number; height: number } } {
  const screen = (d as { screen?: { width: number; height: number } }).screen;
  return screen ? { screen } : {};
}

/** A persistent-profile browser: exactly one context, owned by the profile directory. */
class PersistentBrowser implements BrowserAdapter {
  readonly id = createId('pwbrowser', 5);
  private connected = true;
  private readonly listeners = new Set<() => void>();
  constructor(
    private readonly ctx: pw.BrowserContext,
    readonly engine: EngineName,
  ) {
    ctx.on('close', () => {
      this.connected = false;
      for (const l of this.listeners) l();
    });
  }
  readonly performanceTracing = null;
  version(): string {
    return this.ctx.browser()?.version() ?? 'persistent';
  }
  isConnected(): boolean {
    return this.connected;
  }
  newContext(): Promise<BrowserContextAdapter> {
    return Promise.reject(new Error('A persistent-profile browser has a single context; open pages in it instead.'));
  }
  contexts(): BrowserContextAdapter[] {
    return this.connected ? [PlaywrightContext.wrap(this.ctx)] : [];
  }
  onDisconnected(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  close(): Promise<void> {
    return this.ctx.close();
  }
  pid(): number | null {
    return null;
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
    // Firefox bypasses proxies for localhost unless hijacking is allowed (set in launchOptions), and
    // Chromium refuses to run its sandbox as root (common in containers).
    const launchOptions = this.launchOptions(options);
    const browser = await type.launch(launchOptions);
    return new PlaywrightBrowser(browser, options.engine, null);
  }

  private launchOptions(options: LaunchOptions): pw.LaunchOptions {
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
    if (options.engine === 'firefox' && options.proxy) launchOptions.firefoxUserPrefs = { 'network.proxy.allow_hijacking_localhost': true };
    if (options.engine === 'chromium' && process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0)
      launchOptions.chromiumSandbox = false;
    return launchOptions;
  }

  async launchPersistent(
    options: LaunchOptions & { userDataDir: string; context: ContextOptions },
  ): Promise<{ browser: BrowserAdapter; context: BrowserContextAdapter }> {
    const ctx = await engineType(options.engine).launchPersistentContext(options.userDataDir, {
      ...this.launchOptions(options),
      ...(options.context as pw.BrowserContextOptions),
    });
    persistentEngines.set(ctx, options.engine);
    return { browser: new PersistentBrowser(ctx, options.engine), context: PlaywrightContext.wrap(ctx) };
  }

  devices(): DeviceDescriptor[] {
    return Object.entries(pw.devices).map(([name, d]) => ({
      name,
      userAgent: d.userAgent,
      viewport: d.viewport,
      ...screenOf(d),
      deviceScaleFactor: d.deviceScaleFactor,
      isMobile: d.isMobile,
      hasTouch: d.hasTouch,
      defaultBrowserType: d.defaultBrowserType,
    }));
  }

  async newApiRequest(options: Parameters<BrowserEngineAdapter['newApiRequest']>[0]): Promise<ApiRequestAdapter> {
    const o: Parameters<typeof pw.request.newContext>[0] = {};
    if (options.proxy) o.proxy = options.proxy;
    if (options.storageState) o.storageState = options.storageState as never;
    if (options.userAgent) o.userAgent = options.userAgent;
    if (options.extraHTTPHeaders) o.extraHTTPHeaders = options.extraHTTPHeaders;
    const api = await pw.request.newContext(o);
    return {
      fetch: async (url, f) => {
        const req: Parameters<pw.APIRequestContext['fetch']>[1] = { method: f.method, maxRedirects: f.maxRedirects ?? 0, failOnStatusCode: false };
        if (f.headers) req.headers = f.headers;
        if (f.data !== undefined) req.data = f.data;
        if (f.timeout !== undefined) req.timeout = f.timeout;
        if (f.ignoreHTTPSErrors) req.ignoreHTTPSErrors = true;
        const res = await api.fetch(url, req);
        try {
          return { url: res.url(), status: res.status(), statusText: res.statusText(), headers: res.headers(), body: await res.body() };
        } finally {
          await res.dispose();
        }
      },
      storageState: async () => (await api.storageState()) as StorageState,
      cookies: async (urls) => (await api.cookies(urls)) as Cookie[],
      addCookies: (cookies) => api.addCookies(cookies as never),
      clearCookies: (filter) => api.clearCookies(filter),
      dispose: () => api.dispose(),
    };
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
