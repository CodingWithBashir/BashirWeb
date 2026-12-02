/**
 * Engine-neutral browser adapter interfaces.
 *
 * The public BashirWeb API is built on these interfaces, not on Playwright types, so that
 * alternative automation engines (e.g. raw CDP, WebDriver BiDi) can be added later by
 * implementing `BrowserEngineAdapter`.
 */

export type EngineName = 'chromium' | 'firefox' | 'webkit';
export type WaitUntil = 'load' | 'domcontentloaded' | 'networkidle' | 'commit';

export interface Viewport {
  width: number;
  height: number;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaunchOptions {
  engine: EngineName;
  headless: boolean;
  executablePath?: string;
  channel?: string;
  args?: string[];
  slowMo?: number;
  timeout?: number;
  proxy?: { server: string; bypass?: string; username?: string; password?: string };
  env?: Record<string, string | undefined>;
  downloadsPath?: string;
}

export interface ContextOptions {
  viewport?: Viewport | null;
  deviceScaleFactor?: number;
  userAgent?: string;
  locale?: string;
  timezoneId?: string;
  storageState?: StorageState;
  acceptDownloads?: boolean;
  hasTouch?: boolean;
  isMobile?: boolean;
  ignoreHTTPSErrors?: boolean;
  javaScriptEnabled?: boolean;
  permissions?: string[];
  extraHTTPHeaders?: Record<string, string>;
  colorScheme?: 'light' | 'dark' | 'no-preference';
}

export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
}

export interface StorageState {
  cookies: Cookie[];
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

export interface ScreenshotOptions {
  fullPage?: boolean;
  clip?: BoundingBox;
  type?: 'png' | 'jpeg';
  quality?: number;
  omitBackground?: boolean;
  animations?: 'disabled' | 'allow';
  timeout?: number;
}

export interface ResponseInfo {
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** Redirect chain (earliest first) that led to this response. */
  redirectChain: string[];
}

export interface RequestInfo {
  id: string;
  url: string;
  method: string;
  resourceType: string;
  headers: Record<string, string>;
  isNavigation: boolean;
  frameUrl: string | null;
  redirectedFrom: string | null;
  postDataSize: number;
}

export interface ResponseEvent {
  requestId: string;
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  fromServiceWorker: boolean;
  /** Timing in ms relative to request start; -1 when unavailable. */
  timing: { responseStart: number; responseEnd: number };
  remoteAddress: string | null;
}

export interface RequestFailedEvent {
  requestId: string;
  url: string;
  errorText: string;
}

export interface ConsoleMessage {
  type: string;
  text: string;
  location: string | null;
}

export interface DialogAdapter {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  defaultValue: string;
  accept(promptText?: string): Promise<void>;
  dismiss(): Promise<void>;
}

export interface DownloadAdapter {
  url(): string;
  suggestedFilename(): string;
  saveAs(path: string): Promise<void>;
  failure(): Promise<string | null>;
  cancel(): Promise<void>;
  delete(): Promise<void>;
}

export type RouteDecision =
  { action: 'continue' } | { action: 'abort'; errorCode?: string } | { action: 'fulfill'; status: number; body: string; contentType?: string };
export type RouteHandler = (request: RequestInfo) => RouteDecision | Promise<RouteDecision>;

export interface ElementState {
  attached: boolean;
  visible: boolean;
  enabled: boolean;
  editable: boolean;
  checked: boolean | null;
}

/** A lazily-resolved element reference within a frame. */
export interface LocatorAdapter {
  readonly selector: string;
  count(): Promise<number>;
  nth(index: number): LocatorAdapter;
  click(options?: {
    button?: 'left' | 'right' | 'middle';
    clickCount?: number;
    timeout?: number;
    force?: boolean;
    position?: { x: number; y: number };
    modifiers?: Array<'Alt' | 'Control' | 'Meta' | 'Shift'>;
  }): Promise<void>;
  dblclick(options?: { timeout?: number }): Promise<void>;
  hover(options?: { timeout?: number }): Promise<void>;
  tap(options?: { timeout?: number }): Promise<void>;
  focus(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  type(text: string, options?: { delay?: number; timeout?: number }): Promise<void>;
  press(key: string, options?: { timeout?: number }): Promise<void>;
  check(options?: { timeout?: number }): Promise<void>;
  uncheck(options?: { timeout?: number }): Promise<void>;
  selectOption(values: Array<{ value?: string; label?: string; index?: number }>, options?: { timeout?: number }): Promise<string[]>;
  setInputFiles(files: string[], options?: { timeout?: number }): Promise<void>;
  dragTo(target: LocatorAdapter, options?: { timeout?: number }): Promise<void>;
  scrollIntoView(options?: { timeout?: number }): Promise<void>;
  boundingBox(options?: { timeout?: number }): Promise<BoundingBox | null>;
  screenshot(options?: { type?: 'png' | 'jpeg'; timeout?: number }): Promise<Buffer>;
  textContent(options?: { timeout?: number }): Promise<string | null>;
  innerText(options?: { timeout?: number }): Promise<string>;
  inputValue(options?: { timeout?: number }): Promise<string>;
  getAttribute(name: string, options?: { timeout?: number }): Promise<string | null>;
  state(): Promise<ElementState>;
  waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
  evaluate<R, A>(fn: (element: Element, arg: A) => R | Promise<R>, arg: A): Promise<R>;
}

/** A document context (main frame or iframe). */
export interface FrameAdapter {
  readonly id: string;
  name(): string;
  url(): string;
  isMain(): boolean;
  isDetached(): boolean;
  parent(): FrameAdapter | null;
  locator(selector: string): LocatorAdapter;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  content(): Promise<string>;
  title(): Promise<string>;
}

export interface PageAdapterEvents {
  request: RequestInfo;
  response: ResponseEvent;
  requestfailed: RequestFailedEvent;
  requestfinished: { requestId: string; url: string };
  framenavigated: { url: string; isMainFrame: boolean };
  dialog: DialogAdapter;
  download: DownloadAdapter;
  popup: PageAdapter;
  console: ConsoleMessage;
  pageerror: { message: string };
  load: Record<string, never>;
  domcontentloaded: Record<string, never>;
  close: Record<string, never>;
  crash: Record<string, never>;
}

export interface PageAdapter {
  readonly id: string;
  mainFrame(): FrameAdapter;
  frames(): FrameAdapter[];
  url(): string;
  title(): Promise<string>;
  content(): Promise<string>;
  setContent(html: string, options?: { waitUntil?: WaitUntil; timeout?: number }): Promise<void>;
  goto(url: string, options?: { waitUntil?: WaitUntil; timeout?: number; referer?: string }): Promise<ResponseInfo | null>;
  reload(options?: { waitUntil?: WaitUntil; timeout?: number }): Promise<ResponseInfo | null>;
  goBack(options?: { waitUntil?: WaitUntil; timeout?: number }): Promise<ResponseInfo | null>;
  goForward(options?: { waitUntil?: WaitUntil; timeout?: number }): Promise<ResponseInfo | null>;
  waitForLoadState(state: 'load' | 'domcontentloaded' | 'networkidle', options?: { timeout?: number }): Promise<void>;
  waitForURL(predicate: (url: string) => boolean, options?: { timeout?: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  waitForFunction<A>(fn: (arg: A) => unknown, arg: A, options?: { timeout?: number; polling?: number }): Promise<void>;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  locator(selector: string): LocatorAdapter;
  screenshot(options?: ScreenshotOptions): Promise<Buffer>;
  viewport(): Viewport | null;
  setViewport(viewport: Viewport): Promise<void>;
  mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>;
    click(x: number, y: number, options?: { button?: 'left' | 'right' | 'middle'; clickCount?: number }): Promise<void>;
    down(options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
    up(options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
  };
  keyboard: {
    press(key: string, options?: { delay?: number }): Promise<void>;
    type(text: string, options?: { delay?: number }): Promise<void>;
    down(key: string): Promise<void>;
    up(key: string): Promise<void>;
    insertText(text: string): Promise<void>;
  };
  touchscreen: { tap(x: number, y: number): Promise<void> };
  route(handler: RouteHandler): Promise<void>;
  unroute(): Promise<void>;
  /**
   * Intercepts WebSocket connections opened by the page. The handler decides whether the connection may
   * proceed; refused connections are closed with code 1008. Optional: adapters without support omit it.
   */
  routeWebSockets?(handler: (url: string) => Promise<boolean>): Promise<void>;
  bringToFront(): Promise<void>;
  setDefaultTimeout(ms: number): void;
  close(): Promise<void>;
  isClosed(): boolean;
  on<K extends keyof PageAdapterEvents>(event: K, listener: (payload: PageAdapterEvents[K]) => void): () => void;
}

export interface BrowserContextAdapter {
  readonly id: string;
  newPage(): Promise<PageAdapter>;
  pages(): PageAdapter[];
  cookies(urls?: string[]): Promise<Cookie[]>;
  /** Each cookie needs either `url` or `domain` + `path`. */
  addCookies(cookies: Array<Partial<Cookie> & { name: string; value: string; url?: string }>): Promise<void>;
  clearCookies(): Promise<void>;
  storageState(): Promise<StorageState>;
  grantPermissions(permissions: string[], origin?: string): Promise<void>;
  setOffline(offline: boolean): Promise<void>;
  route(handler: RouteHandler): Promise<void>;
  onPage(listener: (page: PageAdapter) => void): () => void;
  close(): Promise<void>;
}

export interface BrowserAdapter {
  readonly id: string;
  readonly engine: EngineName;
  version(): string;
  isConnected(): boolean;
  newContext(options?: ContextOptions): Promise<BrowserContextAdapter>;
  contexts(): BrowserContextAdapter[];
  onDisconnected(listener: () => void): () => void;
  close(): Promise<void>;
  /** OS process id when known (local launches). */
  pid(): number | null;
}

/** Factory responsible for launching or connecting browsers for an engine implementation. */
export interface BrowserEngineAdapter {
  readonly name: string;
  readonly supportedEngines: readonly EngineName[];
  launch(options: LaunchOptions): Promise<BrowserAdapter>;
  connect(endpoint: string, options: { engine: EngineName; timeout?: number; headers?: Record<string, string> }): Promise<BrowserAdapter>;
  /** Returns the default executable path for an engine, if the engine is installed. */
  executablePath(engine: EngineName): string | null;
}
