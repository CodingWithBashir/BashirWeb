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
  /**
   * Launch channel. Use `'chrome'` for Google Chrome, `'msedge'` for Microsoft Edge,
   * `'chrome-beta'` / `'msedge-beta'` for beta builds. Playwright channels
   * (`'chromium'`, `'firefox'`, `'webkit'`) are the default engine builds.
   * Passing `'chrome'` launches the installed Google Chrome browser.
   */
  channel?: 'chrome' | 'msedge' | 'chrome-beta' | 'msedge-beta' | 'chromium' | 'firefox' | 'webkit' | string;
  args?: string[];
  slowMo?: number;
  timeout?: number;
  proxy?: { server: string; bypass?: string; username?: string; password?: string };
  env?: Record<string, string | undefined>;
  downloadsPath?: string;
}

export interface Geolocation {
  latitude: number;
  longitude: number;
  accuracy?: number;
}

export interface HttpCredentials {
  username: string;
  password: string;
  /** Only send the credentials to this origin (recommended). */
  origin?: string;
  /** 'always' sends them preemptively; 'unauthorized' (default) only after a 401 challenge. */
  send?: 'always' | 'unauthorized';
}

export interface MediaEmulation {
  media?: 'screen' | 'print' | null;
  colorScheme?: 'light' | 'dark' | 'no-preference' | null;
  reducedMotion?: 'reduce' | 'no-preference' | null;
  forcedColors?: 'active' | 'none' | null;
  contrast?: 'more' | 'no-preference' | null;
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
  reducedMotion?: 'reduce' | 'no-preference';
  forcedColors?: 'active' | 'none';
  contrast?: 'more' | 'no-preference';
  screen?: Viewport;
  geolocation?: Geolocation;
  offline?: boolean;
  httpCredentials?: HttpCredentials;
  /** Absolute directory for page videos (WebM). */
  recordVideo?: { dir: string; size?: Viewport };
  serviceWorkers?: 'allow' | 'block';
  bypassCSP?: boolean;
}

/** A device descriptor (viewport, user agent, scale, touch) as shipped by the engine. */
export interface DeviceDescriptor {
  name: string;
  userAgent: string;
  viewport: Viewport;
  screen?: Viewport;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  defaultBrowserType: EngineName;
}

export interface PdfOptions {
  format?: string;
  width?: string | number;
  height?: string | number;
  landscape?: boolean;
  scale?: number;
  printBackground?: boolean;
  pageRanges?: string;
  margin?: { top?: string | number; right?: string | number; bottom?: string | number; left?: string | number };
  displayHeaderFooter?: boolean;
  headerTemplate?: string;
  footerTemplate?: string;
  preferCSSPageSize?: boolean;
  outline?: boolean;
  tagged?: boolean;
}

export interface AriaSnapshotOptions {
  /** 'ai' adds [ref=eN] markers that can be targeted with the selector `aria-ref=eN`. */
  mode?: 'default' | 'ai';
  depth?: number;
  timeout?: number;
}

export interface ClockAdapter {
  install(options?: { time?: number | string | Date }): Promise<void>;
  fastForward(ticks: number | string): Promise<void>;
  runFor(ticks: number | string): Promise<void>;
  pauseAt(time: number | string | Date): Promise<void>;
  resume(): Promise<void>;
  setFixedTime(time: number | string | Date): Promise<void>;
  setSystemTime(time: number | string | Date): Promise<void>;
}

export interface VideoAdapter {
  path(): Promise<string>;
  saveAs(path: string): Promise<void>;
  delete(): Promise<void>;
}

export interface ScreencastFrame {
  data: Buffer;
  timestamp: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface ScreencastOptions {
  /** Write a WebM recording to this absolute path. */
  path?: string;
  onFrame?: (frame: ScreencastFrame) => void | Promise<void>;
  size?: Viewport;
  quality?: number;
  fps?: number;
}

export interface JSCoverageEntry {
  url: string;
  scriptId: string;
  source?: string;
  functions: Array<{ functionName: string; isBlockCoverage: boolean; ranges: Array<{ startOffset: number; endOffset: number; count: number }> }>;
}

export interface CSSCoverageEntry {
  url: string;
  text?: string;
  ranges: Array<{ start: number; end: number }>;
}

export interface CoverageAdapter {
  startJSCoverage(options?: { resetOnNavigation?: boolean; reportAnonymousScripts?: boolean }): Promise<void>;
  stopJSCoverage(): Promise<JSCoverageEntry[]>;
  startCSSCoverage(options?: { resetOnNavigation?: boolean }): Promise<void>;
  stopCSSCoverage(): Promise<CSSCoverageEntry[]>;
}

export interface FileChooserAdapter {
  isMultiple(): boolean;
  setFiles(files: string[], options?: { timeout?: number }): Promise<void>;
}

/** A WebSocket opened by the page (observation only). */
export interface WebSocketAdapter {
  url(): string;
  isClosed(): boolean;
  on(event: 'framesent' | 'framereceived', listener: (frame: { payload: string | Buffer }) => void): void;
  on(event: 'close', listener: () => void): void;
  on(event: 'socketerror', listener: (error: string) => void): void;
}

/** A mocked WebSocket connection: the page talks to this handler instead of a server. */
export interface MockWebSocketConnection {
  readonly url: string;
  send(message: string | Buffer): void;
  close(options?: { code?: number; reason?: string }): Promise<void>;
  onMessage(handler: (message: string | Buffer) => void): void;
  onClose(handler: (code: number | undefined, reason: string | undefined) => void): void;
}

export interface TracingStartOptions {
  name?: string;
  title?: string;
  screenshots?: boolean;
  snapshots?: boolean;
  sources?: boolean;
}

export interface HarStartOptions {
  content?: 'omit' | 'embed' | 'attach';
  mode?: 'full' | 'minimal';
  urlFilter?: string | RegExp;
}

export interface HarReplayOptions {
  /** Only serve requests matching this glob or RegExp from the HAR. */
  url?: string | RegExp;
  /** 'abort' (default) fails requests missing from the HAR; 'fallback' sends them to the network. */
  notFound?: 'abort' | 'fallback';
  /** Record missing requests into the HAR instead of serving from it. */
  update?: boolean;
}

/** HTTP client sharing nothing with the page; used for policy-enforced API requests. */
export interface ApiRequestAdapter {
  fetch(
    url: string,
    options: {
      method: string;
      headers?: Record<string, string>;
      data?: string | Buffer;
      timeout?: number;
      maxRedirects?: number;
      ignoreHTTPSErrors?: boolean;
    },
  ): Promise<{ url: string; status: number; statusText: string; headers: Record<string, string>; body: Buffer }>;
  storageState(): Promise<StorageState>;
  cookies(urls?: string[]): Promise<Cookie[]>;
  addCookies(cookies: CookieInput[]): Promise<void>;
  clearCookies(filter?: CookieFilter): Promise<void>;
  dispose(): Promise<void>;
}

/** A cookie to add: either `url`, or `domain` + `path`. */
export type CookieInput = Partial<Cookie> & { name: string; value: string; url?: string };

/** Matches cookies by name, domain and/or path (strings match exactly, RegExps test). */
export interface CookieFilter {
  name?: string | RegExp;
  domain?: string | RegExp;
  path?: string | RegExp;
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
  /** `indexedDB` is present when captured with `{ indexedDB: true }` (opaque Playwright format). */
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }>; indexedDB?: unknown[] }>;
}

export interface WebStorageAdapter {
  getItem(name: string): Promise<string | null>;
  setItem(name: string, value: string): Promise<void>;
  removeItem(name: string): Promise<void>;
  clear(): Promise<void>;
  items(): Promise<Array<{ name: string; value: string }>>;
}

/** A virtual WebAuthn credential. `privateKey` is a secret (base64 PKCS#8). */
export interface VirtualCredential {
  id: string;
  rpId: string;
  userHandle: string;
  privateKey: string;
  publicKey: string;
  signCount: number;
}

export interface CredentialsAdapter {
  install(): Promise<void>;
  create(rpId: string, options?: Partial<Omit<VirtualCredential, 'rpId'>>): Promise<VirtualCredential>;
  get(filter?: { id?: string; rpId?: string }): Promise<VirtualCredential[]>;
  delete(id: string): Promise<void>;
}

/** What `storageState()` captures besides cookies and localStorage. */
export interface StorageStateOptions {
  /** Include IndexedDB databases (Playwright 1.51+ format). */
  indexedDB?: boolean;
}

export interface ScreenshotOptions {
  fullPage?: boolean;
  clip?: BoundingBox;
  type?: 'png' | 'jpeg';
  quality?: number;
  omitBackground?: boolean;
  animations?: 'disabled' | 'allow';
  timeout?: number;
  /** Elements painted over with `maskColor` (default pink) before capture. */
  mask?: LocatorAdapter[];
  maskColor?: string;
  caret?: 'hide' | 'initial';
  /** `css` captures one pixel per CSS pixel regardless of device scale factor. */
  scale?: 'css' | 'device';
  /** Extra CSS applied only while capturing. */
  style?: string;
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
  /** Request body as text (null when there is none or it is binary). Only populated for intercepted requests. */
  postData?: string | null;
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
  /** Reads the response body (fails for redirects and for bodies that are no longer available). */
  body?: () => Promise<Buffer>;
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
  | { action: 'continue'; overrides?: { headers?: Record<string, string>; method?: string; postData?: string | Buffer } }
  | { action: 'abort'; errorCode?: string }
  | { action: 'fulfill'; status: number; body: string | Buffer; contentType?: string; headers?: Record<string, string> };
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
  screenshot(options?: Omit<ScreenshotOptions, 'fullPage' | 'clip'>): Promise<Buffer>;
  textContent(options?: { timeout?: number }): Promise<string | null>;
  innerText(options?: { timeout?: number }): Promise<string>;
  inputValue(options?: { timeout?: number }): Promise<string>;
  getAttribute(name: string, options?: { timeout?: number }): Promise<string | null>;
  state(): Promise<ElementState>;
  /** Strict, non-waiting state query (Playwright `isVisible()` etc.); throws on several matches. */
  is(state: 'visible' | 'hidden' | 'enabled' | 'disabled' | 'editable' | 'checked', options?: { timeout?: number }): Promise<boolean>;
  waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
  evaluate<R, A>(fn: (element: Element, arg: A) => R | Promise<R>, arg: A): Promise<R>;
  evaluateAll<R, A>(fn: (elements: Element[], arg: A) => R | Promise<R>, arg: A): Promise<R>;
  /** Sub-locator: `selector` is resolved inside the matched element(s). */
  locator(selector: string): LocatorAdapter;
  clear(options?: { timeout?: number }): Promise<void>;
  pressSequentially(text: string, options?: { delay?: number; timeout?: number }): Promise<void>;
  selectText(options?: { timeout?: number }): Promise<void>;
  setChecked(checked: boolean, options?: { timeout?: number }): Promise<void>;
  blur(options?: { timeout?: number }): Promise<void>;
  dispatchEvent(type: string, eventInit?: Record<string, unknown>, options?: { timeout?: number }): Promise<void>;
  highlight(): Promise<void>;
  innerHTML(options?: { timeout?: number }): Promise<string>;
  allInnerTexts(): Promise<string[]>;
  allTextContents(): Promise<string[]>;
  ariaSnapshot(options?: { timeout?: number }): Promise<string>;
  /** Simulates dropping files and/or data (by MIME type) onto the element. */
  drop(payload: { files?: string[]; data?: Record<string, string> }, options?: { timeout?: number }): Promise<void>;
}

/** A document context (main frame or iframe). */
export interface FrameAdapter {
  readonly id: string;
  name(): string;
  url(): string;
  isMain(): boolean;
  isDetached(): boolean;
  parent(): FrameAdapter | null;
  children(): FrameAdapter[];
  waitForLoadState(state: 'load' | 'domcontentloaded' | 'networkidle', options?: { timeout?: number }): Promise<void>;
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
  framenavigated: { url: string; isMainFrame: boolean; frame?: FrameAdapter };
  frameattached: { frame: FrameAdapter };
  framedetached: { frame: FrameAdapter };
  dialog: DialogAdapter;
  download: DownloadAdapter;
  popup: PageAdapter;
  console: ConsoleMessage;
  pageerror: { message: string };
  websocket: WebSocketAdapter;
  filechooser: FileChooserAdapter;
  worker: { url: string };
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
    dblclick(x: number, y: number, options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
  };
  keyboard: {
    press(key: string, options?: { delay?: number }): Promise<void>;
    type(text: string, options?: { delay?: number }): Promise<void>;
    down(key: string): Promise<void>;
    up(key: string): Promise<void>;
    insertText(text: string): Promise<void>;
  };
  touchscreen: { tap(x: number, y: number): Promise<void> };
  /** `localStorage` / `sessionStorage` of the page's current origin. */
  webStorage(kind: 'local' | 'session'): WebStorageAdapter;
  route(handler: RouteHandler): Promise<void>;
  unroute(): Promise<void>;
  /**
   * Intercepts WebSocket connections opened by the page. The handler decides whether the connection may
   * proceed; refused connections are closed with code 1008. Optional: adapters without support omit it.
   */
  routeWebSockets?(handler: (url: string) => Promise<boolean>): Promise<void>;
  bringToFront(): Promise<void>;
  pdf(options?: PdfOptions): Promise<Buffer>;
  emulateMedia(options: MediaEmulation): Promise<void>;
  ariaSnapshot(options?: AriaSnapshotOptions): Promise<string>;
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
  addInitScript(script: string): Promise<void>;
  addScriptTag(options: { content?: string; url?: string; type?: string }): Promise<void>;
  addStyleTag(options: { content?: string; url?: string }): Promise<void>;
  exposeFunction(name: string, fn: (...args: unknown[]) => unknown): Promise<void>;
  readonly clock: ClockAdapter;
  /** Null unless the context records video. */
  video(): VideoAdapter | null;
  startScreencast(options: ScreencastOptions): Promise<void>;
  stopScreencast(): Promise<void>;
  /** Chromium only; null on other engines. */
  readonly coverage: CoverageAdapter | null;
  workers(): Array<{ url: string }>;
  /** Runs `handler` whenever an element matching `selector` (e.g. a cookie banner) blocks an action. */
  addLocatorHandler(selector: string, handler: () => Promise<void>, options?: { times?: number; noWaitAfter?: boolean }): Promise<void>;
  removeLocatorHandler(selector: string): Promise<void>;
  routeFromHAR(path: string, options?: HarReplayOptions): Promise<void>;
  /** Mocks WebSockets whose URL matches; the handler replaces the server. Returns an unroute function. */
  mockWebSocket(match: (url: string) => boolean, handler: (ws: MockWebSocketConnection) => void): Promise<() => Promise<void>>;
  requestGC(): Promise<void>;
  /** Opens the Playwright Inspector and pauses (headed mode only). */
  pause(): Promise<void>;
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
  addCookies(cookies: CookieInput[]): Promise<void>;
  clearCookies(filter?: CookieFilter): Promise<void>;
  setHTTPCredentials(credentials: HttpCredentials | null): Promise<void>;
  /** Virtual WebAuthn authenticator (Playwright's `context.credentials`). */
  readonly credentials: CredentialsAdapter;
  /** Running service workers (Chromium; empty elsewhere). */
  serviceWorkers(): Array<{ url: string }>;
  onServiceWorker(listener: (worker: { url: string }) => void): () => void;
  storageState(options?: StorageStateOptions): Promise<StorageState>;
  grantPermissions(permissions: string[], origin?: string): Promise<void>;
  clearPermissions(): Promise<void>;
  setOffline(offline: boolean): Promise<void>;
  setGeolocation(geolocation: Geolocation | null): Promise<void>;
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
  setStorageState(state: StorageState): Promise<void>;
  addInitScript(script: string): Promise<void>;
  exposeFunction(name: string, fn: (...args: unknown[]) => unknown): Promise<void>;
  routeFromHAR(path: string, options?: HarReplayOptions): Promise<void>;
  tracing: {
    start(options?: TracingStartOptions): Promise<void>;
    startChunk(options?: { name?: string; title?: string }): Promise<void>;
    stopChunk(path?: string): Promise<void>;
    stop(path?: string): Promise<void>;
    group(name: string): Promise<void>;
    groupEnd(): Promise<void>;
    startHar(path: string, options?: HarStartOptions): Promise<void>;
    stopHar(): Promise<void>;
  };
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
  /** Chromium performance tracing (Chrome trace-event JSON). Null on other engines. */
  readonly performanceTracing: {
    start(page: PageAdapter | null, options?: { screenshots?: boolean; categories?: string[] }): Promise<void>;
    stop(): Promise<Buffer>;
  } | null;
}

/** Factory responsible for launching or connecting browsers for an engine implementation. */
export interface BrowserEngineAdapter {
  readonly name: string;
  readonly supportedEngines: readonly EngineName[];
  launch(options: LaunchOptions): Promise<BrowserAdapter>;
  connect(endpoint: string, options: { engine: EngineName; timeout?: number; headers?: Record<string, string> }): Promise<BrowserAdapter>;
  /** Returns the default executable path for an engine, if the engine is installed. */
  executablePath(engine: EngineName): string | null;
  /**
   * Launches a browser with a persistent profile directory. The returned browser has exactly one
   * context (the profile); `newContext` is not available on it.
   */
  launchPersistent(
    options: LaunchOptions & { userDataDir: string; context: ContextOptions },
  ): Promise<{ browser: BrowserAdapter; context: BrowserContextAdapter }>;
  /** Device descriptors known to the engine (e.g. "iPhone 13", "Pixel 7"). */
  devices(): DeviceDescriptor[];
  /** A standalone HTTP client routed through `proxy` (the egress proxy). */
  newApiRequest(options: {
    proxy?: LaunchOptions['proxy'];
    storageState?: StorageState;
    userAgent?: string;
    extraHTTPHeaders?: Record<string, string>;
  }): Promise<ApiRequestAdapter>;
}
