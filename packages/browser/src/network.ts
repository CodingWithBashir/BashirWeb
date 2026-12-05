import type { NetworkPolicy, PolicyDecision } from '@dream_engine/security';
import { redactHeaders, redactUrl, type EventBus } from '@dream_engine/core';
import { readFileSync } from 'node:fs';
import { TimeoutError, ValidationError } from '@dream_engine/core';
import type { PageAdapter, RequestInfo, ResponseEvent, RouteDecision } from './adapter/types.js';

export interface NetworkEntry {
  id: string;
  url: string;
  method: string;
  resourceType: string;
  isNavigation: boolean;
  startedAt: number;
  status: number | null;
  statusText: string | null;
  durationMs: number | null;
  failed: boolean;
  errorText: string | null;
  blocked: boolean;
  blockedReason: string | null;
  redirectedFrom: string | null;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string> | null;
  contentType: string | null;
  contentLength: number | null;
  fromServiceWorker: boolean;
  /** True when the response came from `page.mock()` rather than the network. */
  mocked?: boolean;
}

export interface NetworkSummary {
  total: number;
  failed: number;
  blocked: number;
  byType: Record<string, number>;
  byStatus: Record<string, number>;
  totalBytes: number;
  slowest: Array<{ url: string; durationMs: number }>;
}

export type BlockRule = { resourceTypes?: string[]; urlPattern?: RegExp | string; reason?: string };

/** A URL glob (`**` any characters, `*` any except `/`), an exact URL, a RegExp, or a predicate. */
export type UrlMatch = string | RegExp | ((url: string) => boolean);

/** A canned response for `page.mock()`. Exactly one of `body`, `json` or `path` (local file) may be set. */
export interface MockResponse {
  status?: number;
  headers?: Record<string, string>;
  contentType?: string;
  body?: string | Buffer;
  json?: unknown;
  path?: string;
  /**
   * Base the response on a fetched one (from `request.fetch()`, Playwright's `route.fulfill({ response })`):
   * its status, headers and body are used unless overridden by the other fields.
   */
  response?: { status: number; headers: Record<string, string>; body: Buffer };
}

/** Overrides for `request.fetch()` inside a mock handler. The URL may only change within policy. */
export interface MockFetchOptions {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  postData?: string | Buffer;
  maxRedirects?: number;
  timeout?: number;
}

/** Response of `request.fetch()` (Playwright's `route.fetch`). Pass it as `fulfill.response` to modify it. */
export interface MockFetchResponse {
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: Buffer;
  text(): string;
  json<T = unknown>(): T;
}

/** Performs a mocked request for real (policy-checked; shares the context's cookies). */
export type MockFetcher = (request: MockedRequest, options: MockFetchOptions) => Promise<MockFetchResponse>;

export interface MockedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  resourceType: string;
  isNavigation: boolean;
  /** Request body as text (null when absent or binary). */
  postData: string | null;
  /**
   * Performs the request (optionally modified) through BashirWeb's policy-checked API client and
   * returns the response, so a handler can patch it (Playwright's `route.fetch`). The request and
   * every redirect hop are checked against the network policy.
   */
  fetch(options?: MockFetchOptions): Promise<MockFetchResponse>;
}

/**
 * What to do with a mocked request. Returning `undefined` passes the request on to older mocks and
 * then to the network. `continue` may change headers, method and body, never the URL.
 */
export type MockAction =
  { fulfill: MockResponse } | { abort: true | string } | { continue: true | { headers?: Record<string, string>; method?: string; postData?: string } };

export type MockHandler = (request: MockedRequest) => MockAction | undefined | Promise<MockAction | undefined>;

interface MockEntry {
  match: UrlMatch;
  handler: MockHandler;
  /** What the caller passed (used by `unmock(match, handler)`). */
  original: MockHandler | MockResponse;
  remaining: number;
}

/**
 * An ordered set of mocks (newest first wins). Pages own one; a context owns one that every page
 * of the context consults after its own (Playwright: page routes take precedence over context routes).
 */
export class MockRegistry {
  private readonly entries: MockEntry[] = [];

  constructor(private readonly changed: () => Promise<void> = async () => undefined) {}

  async add(match: UrlMatch, handler: MockHandler | MockResponse, options: { times?: number } = {}): Promise<() => Promise<void>> {
    const fn: MockHandler = typeof handler === 'function' ? handler : () => ({ fulfill: handler });
    if (typeof handler !== 'function') mockResponseDecision(handler); // validate eagerly
    const entry: MockEntry = { match, handler: fn, original: handler, remaining: options.times ?? Infinity };
    if (!(entry.remaining > 0)) throw new TypeError('times must be a positive number');
    this.entries.push(entry);
    await this.changed();
    return async () => {
      this.delete(entry);
      await this.changed();
    };
  }

  /** Removes mocks registered for `match` (compared by value for strings/RegExps), optionally only those with `handler`. */
  async remove(match: UrlMatch, handler?: MockHandler | MockResponse): Promise<number> {
    const same = (a: UrlMatch, b: UrlMatch) => a === b || (a instanceof RegExp && b instanceof RegExp && String(a) === String(b));
    const doomed = this.entries.filter((e) => same(e.match, match) && (handler === undefined || e.original === handler));
    for (const e of doomed) this.delete(e);
    if (doomed.length) await this.changed();
    return doomed.length;
  }

  async clear(): Promise<void> {
    this.entries.length = 0;
    await this.changed();
  }

  get size(): number {
    return this.entries.length;
  }

  /** @internal Newest first. */
  list(): MockEntry[] {
    return [...this.entries].reverse();
  }

  /** @internal Consumes one use of a `times`-limited mock. */
  used(entry: MockEntry): void {
    if (--entry.remaining <= 0) this.delete(entry);
  }

  private delete(entry: MockEntry): void {
    const i = this.entries.indexOf(entry);
    if (i >= 0) this.entries.splice(i, 1);
  }
}

export interface WebSocketEntry {
  id: string;
  url: string;
  openedAt: number;
  closedAt: number | null;
  framesSent: number;
  framesReceived: number;
  bytesSent: number;
  bytesReceived: number;
  error: string | null;
}

export interface CapturedResponse {
  requestId: string;
  url: string;
  status: number;
  statusText: string;
  /** Sensitive headers are redacted. */
  headers: Record<string, string>;
  fromServiceWorker: boolean;
  /** Reads the response body. */
  body(): Promise<Buffer>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

/** Tests a URL against a {@link UrlMatch}. Strings without `*` must match the whole URL. */
export function urlMatches(match: UrlMatch, url: string): boolean {
  if (typeof match === 'function') return match(url);
  if (match instanceof RegExp) {
    match.lastIndex = 0;
    return match.test(url);
  }
  return match.includes('*') ? patternMatches(match, url) : url === match;
}

function mockResponseDecision(r: MockResponse): RouteDecision {
  const set = [r.body !== undefined, r.json !== undefined, r.path !== undefined].filter(Boolean).length;
  if (set > 1) throw new TypeError('A mock response may set only one of body, json or path');
  let body: string | Buffer = r.response?.body ?? '';
  let contentType = r.contentType ?? (r.response ? r.response.headers['content-type'] : undefined);
  if (r.json !== undefined) {
    body = JSON.stringify(r.json);
    contentType ??= 'application/json';
  } else if (r.path !== undefined) {
    body = readFileSync(r.path);
    contentType ??= guessContentType(r.path);
  } else if (r.body !== undefined) body = r.body;
  const d: RouteDecision = { action: 'fulfill', status: r.status ?? r.response?.status ?? 200, body, contentType: contentType ?? 'text/plain' };
  if (r.response || r.headers) {
    // Hop-by-hop and length headers of a fetched response no longer describe the (possibly modified) body.
    const base = Object.fromEntries(
      Object.entries(r.response?.headers ?? {}).filter(
        ([k]) => !['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'set-cookie'].includes(k.toLowerCase()),
      ),
    );
    d.headers = { ...base, ...(r.headers ?? {}) };
  }
  return d;
}

function guessContentType(path: string): string {
  const ext = path.toLowerCase().split('.').pop() ?? '';
  const map: Record<string, string> = {
    html: 'text/html',
    htm: 'text/html',
    json: 'application/json',
    js: 'text/javascript',
    mjs: 'text/javascript',
    css: 'text/css',
    txt: 'text/plain',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    xml: 'application/xml',
    csv: 'text/csv',
    pdf: 'application/pdf',
  };
  return map[ext] ?? 'application/octet-stream';
}

function patternMatches(pattern: RegExp | string, url: string): boolean {
  if (pattern instanceof RegExp) return pattern.test(url);
  if (pattern.includes('*')) {
    const re = new RegExp(
      `^${pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '§')
        .replace(/\*/g, '[^/]*')
        .replace(/§/g, '.*')}$`,
    );
    return re.test(url);
  }
  return url.includes(pattern);
}

/**
 * Records requests/responses for a page with redaction of sensitive headers and URL parameters,
 * and enforces configurable request blocking rules (resource types and URL patterns).
 */
export class NetworkMonitor {
  private readonly entries = new Map<string, NetworkEntry>();
  private readonly order: string[] = [];
  private readonly rules: BlockRule[] = [];
  private readonly mocks = new MockRegistry(() => this.syncRouting());
  private inherited: MockRegistry | null = null;
  private fetcher: MockFetcher | null = null;
  private readonly sockets = new Map<string, WebSocketEntry>();
  private readonly disposers: Array<() => void> = [];
  private routed = false;
  private policy: NetworkPolicy | null = null;
  /** Short-lived cache of resolved-host decisions for request interception (host → decision). */
  private readonly dnsCache = new Map<string, { decision: PolicyDecision; expires: number }>();
  private wsCounter = 0;

  constructor(
    private readonly page: PageAdapter,
    private readonly pageId: string,
    private readonly events: EventBus,
    private readonly maxEntries = 2000,
  ) {
    this.disposers.push(
      page.on('request', (r) => this.onRequest(r)),
      page.on('response', (r) => {
        const e = this.entries.get(r.requestId);
        if (!e) return;
        e.status = r.status;
        e.statusText = r.statusText;
        e.responseHeaders = redactHeaders(r.headers);
        e.contentType = r.headers['content-type'] ?? null;
        const len = r.headers['content-length'];
        e.contentLength = len ? Number(len) : null;
        e.fromServiceWorker = r.fromServiceWorker;
        if (r.headers['x-bashirweb-blocked']) {
          e.blocked = true;
          e.blockedReason = 'network policy (egress proxy)';
        }
        e.durationMs = r.timing.responseEnd >= 0 ? Math.round(r.timing.responseEnd) : Date.now() - e.startedAt;
        this.events.emit('network:response', { pageId: this.pageId, requestId: e.id, url: e.url, status: r.status, duration: e.durationMs });
      }),
      page.on('requestfinished', (r) => {
        const e = this.entries.get(r.requestId);
        if (e && e.durationMs === null) e.durationMs = Date.now() - e.startedAt;
      }),
      page.on('websocket', (ws) => {
        const id = `ws-${++this.wsCounter}`;
        const entry: WebSocketEntry = {
          id,
          url: redactUrl(ws.url()),
          openedAt: Date.now(),
          closedAt: null,
          framesSent: 0,
          framesReceived: 0,
          bytesSent: 0,
          bytesReceived: 0,
          error: null,
        };
        this.sockets.set(id, entry);
        if (this.sockets.size > 200) this.sockets.delete(this.sockets.keys().next().value!);
        const size = (p: string | Buffer) => (typeof p === 'string' ? Buffer.byteLength(p) : p.byteLength);
        ws.on('framesent', (f) => {
          entry.framesSent++;
          entry.bytesSent += size(f.payload);
        });
        ws.on('framereceived', (f) => {
          entry.framesReceived++;
          entry.bytesReceived += size(f.payload);
        });
        ws.on('socketerror', (e) => {
          entry.error = e;
        });
        ws.on('close', () => {
          entry.closedAt = Date.now();
        });
        this.events.emit('network:websocket', { pageId: this.pageId, url: entry.url });
      }),
      page.on('requestfailed', (r) => {
        const e = this.entries.get(r.requestId);
        if (!e) return;
        e.failed = true;
        e.errorText = r.errorText;
        e.durationMs = Date.now() - e.startedAt;
        if (/ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(r.errorText) && !e.blocked) {
          e.blocked = true;
          e.blockedReason ??= 'blocked by client rule';
        }
        if (/ERR_TUNNEL_CONNECTION_FAILED/i.test(r.errorText)) {
          e.blocked = true;
          e.blockedReason ??= 'network policy (egress proxy)';
        }
      }),
    );
  }

  private onRequest(r: RequestInfo): void {
    const entry: NetworkEntry = {
      id: r.id,
      url: redactUrl(r.url),
      method: r.method,
      resourceType: r.resourceType,
      isNavigation: r.isNavigation,
      startedAt: Date.now(),
      status: null,
      statusText: null,
      durationMs: null,
      failed: false,
      errorText: null,
      blocked: false,
      blockedReason: null,
      redirectedFrom: r.redirectedFrom ? redactUrl(r.redirectedFrom) : null,
      requestHeaders: redactHeaders(r.headers),
      responseHeaders: null,
      contentType: null,
      contentLength: null,
      fromServiceWorker: false,
    };
    this.entries.set(r.id, entry);
    this.order.push(r.id);
    if (this.order.length > this.maxEntries) {
      const old = this.order.shift();
      if (old) this.entries.delete(old);
    }
    this.events.emit('network:request', { pageId: this.pageId, requestId: r.id, url: entry.url, method: r.method, resourceType: r.resourceType });
  }

  /** Adds a blocking rule. Installs request interception on first use. */
  async block(rule: BlockRule): Promise<void> {
    this.rules.push(rule);
    await this.ensureRouting();
  }

  /** Removes all blocking rules. Policy enforcement and mocks stay active. */
  async clearBlocks(): Promise<void> {
    this.rules.length = 0;
    await this.releaseRoutingIfIdle();
  }

  /**
   * Answers matching requests from `handler` (or a canned response) instead of the network.
   * The network policy and block rules run first, so a mock never makes a blocked URL reachable.
   * Newer mocks take precedence. Returns a function that removes the mock.
   */
  async mock(match: UrlMatch, handler: MockHandler | MockResponse, options: { times?: number } = {}): Promise<() => Promise<void>> {
    return this.mocks.add(match, handler, options);
  }

  /** Removes the mocks for `match` (all of them, or only those registered with `handler`). Returns how many were removed. */
  unmock(match: UrlMatch, handler?: MockHandler | MockResponse): Promise<number> {
    return this.mocks.remove(match, handler);
  }

  /** Removes every mock registered with {@link mock}. */
  async clearMocks(): Promise<void> {
    await this.mocks.clear();
  }

  /** Number of active mocks. */
  get mockCount(): number {
    return this.mocks.size;
  }

  /** @internal Mocks shared by the browser context; consulted after the page's own. */
  async inheritMocks(registry: MockRegistry): Promise<void> {
    this.inherited = registry;
    await this.syncRouting();
  }

  /** @internal Performs `request.fetch()` for mock handlers. */
  setFetcher(fetcher: MockFetcher): void {
    this.fetcher = fetcher;
  }

  /** @internal Installs or releases interception after mocks changed. */
  async syncRouting(): Promise<void> {
    if (this.mocks.size || this.inherited?.size) await this.ensureRouting();
    else await this.releaseRoutingIfIdle();
  }

  private async releaseRoutingIfIdle(): Promise<void> {
    // Interception must stay while a policy is enforced through it (connected browsers).
    if (this.routed && !this.policy && this.rules.length === 0 && this.mocks.size === 0 && !this.inherited?.size) {
      await this.page.unroute();
      this.routed = false;
    }
  }

  private async applyMocks(req: RequestInfo): Promise<RouteDecision | null> {
    const registries = this.inherited ? [this.mocks, this.inherited] : [this.mocks];
    for (const registry of registries) {
      const decision = await this.applyRegistry(registry, req);
      if (decision) return decision;
    }
    return null;
  }

  private async applyRegistry(registry: MockRegistry, req: RequestInfo): Promise<RouteDecision | null> {
    for (const m of registry.list()) {
      if (!urlMatches(m.match, req.url)) continue;
      const request: MockedRequest = {
        url: req.url,
        method: req.method,
        headers: { ...req.headers },
        resourceType: req.resourceType,
        isNavigation: req.isNavigation,
        postData: req.postData ?? null,
        fetch: async (options = {}) => {
          if (!this.fetcher) throw new ValidationError('request.fetch() is not available for this page');
          return this.fetcher(request, options);
        },
      };
      let action: MockAction | undefined;
      try {
        action = await m.handler(request);
      } catch (error) {
        this.events.emit('network:blocked', {
          pageId: this.pageId,
          url: redactUrl(req.url),
          reason: `mock handler failed: ${(error as Error)?.message ?? 'error'}`,
        });
        return { action: 'abort', errorCode: 'failed' };
      }
      if (action === undefined) continue;
      registry.used(m);
      if ('fulfill' in action) {
        const e = this.entries.get(req.id);
        if (e) e.mocked = true;
        return mockResponseDecision(action.fulfill);
      }
      if ('abort' in action) return { action: 'abort', errorCode: action.abort === true ? 'failed' : action.abort };
      if (action.continue === true) return { action: 'continue' };
      const o: NonNullable<Extract<RouteDecision, { action: 'continue' }>['overrides']> = {};
      if (action.continue.headers) o.headers = action.continue.headers;
      if (action.continue.method) o.method = action.continue.method;
      if (action.continue.postData !== undefined) o.postData = action.continue.postData;
      return { action: 'continue', overrides: o };
    }
    return null;
  }

  /** WebSockets opened by the page (URLs redacted; payloads are counted, not stored). */
  webSockets(): WebSocketEntry[] {
    return [...this.sockets.values()].map((e) => ({ ...e }));
  }

  /** Resolves with the next request whose URL matches. */
  waitForRequest(match: UrlMatch, options: { timeout?: number; method?: string } = {}): Promise<RequestInfo> {
    return this.waitForEvent(
      'request',
      (r) => urlMatches(match, r.url) && (!options.method || r.method === options.method.toUpperCase()),
      options.timeout,
    ).then((r) => ({ ...r, url: redactUrl(r.url), headers: redactHeaders(r.headers) }));
  }

  /** Resolves with the next response whose URL (and optionally status) matches. */
  waitForResponse(match: UrlMatch, options: { timeout?: number; status?: number } = {}): Promise<CapturedResponse> {
    return this.waitForEvent(
      'response',
      (r) => urlMatches(match, r.url) && (options.status === undefined || r.status === options.status),
      options.timeout,
    ).then((r: ResponseEvent) => {
      const body = async () => {
        if (!r.body) throw new Error('Response bodies are not available for this engine adapter');
        return r.body();
      };
      return {
        requestId: r.requestId,
        url: redactUrl(r.url),
        status: r.status,
        statusText: r.statusText,
        headers: redactHeaders(r.headers),
        fromServiceWorker: r.fromServiceWorker,
        body,
        text: async () => (await body()).toString('utf8'),
        json: async <T>() => JSON.parse((await body()).toString('utf8')) as T,
      };
    });
  }

  private waitForEvent<K extends 'request' | 'response'>(
    event: K,
    test: (payload: K extends 'request' ? RequestInfo : ResponseEvent) => boolean,
    timeout = 30_000,
  ): Promise<K extends 'request' ? RequestInfo : ResponseEvent> {
    type P = K extends 'request' ? RequestInfo : ResponseEvent;
    return new Promise<P>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new TimeoutError(`No matching ${event} within ${timeout}ms`, { details: { timeout } }));
      }, timeout);
      const off = this.page.on(event, ((payload: P) => {
        let ok = false;
        try {
          ok = test(payload);
        } catch {
          ok = false;
        }
        if (!ok) return;
        clearTimeout(timer);
        off();
        resolve(payload);
      }) as never);
    });
  }

  private async ensureRouting(): Promise<void> {
    if (this.routed) return;
    this.routed = true;
    await this.page.route(async (req): Promise<RouteDecision> => {
      if (this.policy && /^(https?|wss?):/i.test(req.url)) {
        const decision = await this.checkPolicy(req.url);
        if (!decision.allowed) {
          const reason = `network policy (request interception): ${decision.reason ?? 'blocked'}`;
          const e = this.entries.get(req.id);
          if (e) {
            e.blocked = true;
            e.blockedReason = reason;
          }
          this.events.emit('network:blocked', { pageId: this.pageId, url: redactUrl(req.url), reason });
          return { action: 'abort', errorCode: 'blockedbyclient' };
        }
      }
      for (const rule of this.rules) {
        const typeHit = rule.resourceTypes?.includes(req.resourceType) ?? false;
        const urlHit = rule.urlPattern !== undefined && patternMatches(rule.urlPattern, req.url);
        if (typeHit || urlHit) {
          const e = this.entries.get(req.id);
          if (e) {
            e.blocked = true;
            e.blockedReason = rule.reason ?? (typeHit ? `resource type ${req.resourceType} blocked` : 'URL pattern blocked');
          }
          return { action: 'abort', errorCode: 'blockedbyclient' };
        }
      }
      return (await this.applyMocks(req)) ?? { action: 'continue' };
    });
  }

  /**
   * Enforces a network policy by intercepting every request. Used when the browser is not behind
   * the egress proxy (e.g. connected via `connect()`). HTTP(S) requests and WebSockets are checked
   * statically and after resolving the host's DNS records, so internal hostnames are caught. The browser
   * still resolves the name itself afterwards, so a DNS-rebinding race remains possible; only the
   * egress proxy (launched browsers) pins the checked address.
   */
  async enforcePolicy(policy: NetworkPolicy): Promise<void> {
    const first = this.policy === null;
    this.policy = policy;
    this.dnsCache.clear();
    await this.ensureRouting();
    if (first && this.page.routeWebSockets) {
      await this.page.routeWebSockets(async (url) => {
        const current = this.policy;
        if (!current) return true;
        const decision = await this.checkPolicy(url);
        if (!decision.allowed) this.recordBlockedWebSocket(url, `network policy (request interception): ${decision.reason ?? 'blocked'}`);
        return decision.allowed;
      });
    }
  }

  /** Static URL check plus DNS resolution of the host (cached for a few seconds per host). */
  private async checkPolicy(url: string): Promise<PolicyDecision> {
    const policy = this.policy!;
    const staticDecision = policy.checkUrl(url);
    if (!staticDecision.allowed) return staticDecision;
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      return { allowed: false, reason: 'invalid URL' };
    }
    const now = Date.now();
    const cached = this.dnsCache.get(host);
    if (cached && cached.expires > now) return cached.decision;
    const decision = await policy.checkUrlResolved(url);
    if (this.dnsCache.size > 500) this.dnsCache.clear();
    this.dnsCache.set(host, { decision, expires: now + 10_000 });
    return decision;
  }

  private recordBlockedWebSocket(url: string, reason: string): void {
    const id = `ws-${++this.wsCounter}`;
    const safeUrl = redactUrl(url);
    this.entries.set(id, {
      id,
      url: safeUrl,
      method: 'GET',
      resourceType: 'websocket',
      isNavigation: false,
      startedAt: Date.now(),
      status: null,
      statusText: null,
      durationMs: 0,
      failed: true,
      errorText: 'WebSocket closed (1008)',
      blocked: true,
      blockedReason: reason,
      redirectedFrom: null,
      requestHeaders: {},
      responseHeaders: null,
      contentType: null,
      contentLength: null,
      fromServiceWorker: false,
    });
    this.order.push(id);
    this.events.emit('network:blocked', { pageId: this.pageId, url: safeUrl, reason });
  }

  /** Returns recorded entries (oldest first), optionally filtered. */
  list(filter: { resourceType?: string; failedOnly?: boolean; urlIncludes?: string; limit?: number } = {}): NetworkEntry[] {
    let out = this.order.map((id) => this.entries.get(id)).filter((e): e is NetworkEntry => Boolean(e));
    if (filter.resourceType) out = out.filter((e) => e.resourceType === filter.resourceType);
    if (filter.failedOnly) out = out.filter((e) => e.failed || (e.status !== null && e.status >= 400));
    if (filter.urlIncludes) out = out.filter((e) => e.url.includes(filter.urlIncludes!));
    if (filter.limit) out = out.slice(-filter.limit);
    return out.map((e) => ({ ...e }));
  }

  /** Failed requests: network errors and HTTP status >= 400. */
  failures(): NetworkEntry[] {
    return this.list({ failedOnly: true });
  }

  summary(): NetworkSummary {
    const all = this.list();
    const byType: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    let totalBytes = 0;
    for (const e of all) {
      byType[e.resourceType] = (byType[e.resourceType] ?? 0) + 1;
      const key = e.status === null ? (e.failed ? 'failed' : 'pending') : `${Math.floor(e.status / 100)}xx`;
      byStatus[key] = (byStatus[key] ?? 0) + 1;
      totalBytes += e.contentLength ?? 0;
    }
    const slowest = all
      .filter((e) => e.durationMs !== null)
      .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
      .slice(0, 5)
      .map((e) => ({ url: e.url, durationMs: e.durationMs ?? 0 }));
    return {
      total: all.length,
      failed: all.filter((e) => e.failed || (e.status ?? 0) >= 400).length,
      blocked: all.filter((e) => e.blocked).length,
      byType,
      byStatus,
      totalBytes,
      slowest,
    };
  }

  clear(): void {
    this.entries.clear();
    this.order.length = 0;
  }

  dispose(): void {
    for (const d of this.disposers.splice(0)) d();
  }
}
