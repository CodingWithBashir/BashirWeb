import { NavigationError, SecurityError, TimeoutError, ValidationError, redactUrl } from '@dream_engine/core';
import type { NetworkPolicy } from '@dream_engine/security';
import type { ApiRequestAdapter, Cookie, CookieFilter, CookieInput, StorageState } from './adapter/types.js';

export interface ApiRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  /** Appended to the URL's query string. */
  params?: Record<string, string | number | boolean>;
  /** Raw body. Use at most one of `data`, `json` and `form`. */
  data?: string | Buffer;
  /** JSON body (sets content-type: application/json). */
  json?: unknown;
  /** URL-encoded form body (sets content-type: application/x-www-form-urlencoded). */
  form?: Record<string, string | number | boolean>;
  timeout?: number;
  /** Redirects to follow; each hop is checked against the network policy. Default: network.maxRedirects. */
  maxRedirects?: number;
  /** Reject responses larger than this many bytes (default 50 MB). */
  maxBytes?: number;
}

export interface ApiResponse {
  /** Final URL after redirects. */
  url: string;
  status: number;
  statusText: string;
  ok: boolean;
  headers: Record<string, string>;
  body: Buffer;
  /** URLs that redirected, oldest first (redacted). */
  redirectChain: string[];
  text(): string;
  json<T = unknown>(): T;
}

/**
 * External cookie storage for an `ApiRequest`, e.g. a browser context's cookie jar. `header`
 * returns the Cookie header for a URL; `store` receives the Set-Cookie lines of each response.
 */
export interface ApiCookieJar {
  header(url: string): Promise<string | null>;
  store(url: string, setCookie: string[]): Promise<void>;
}

const REDIRECT = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

/**
 * An HTTP client for API calls (REST endpoints, file fetches) that shares no state with pages.
 * Every request and every redirect hop is checked against the network policy, including DNS
 * resolution, and traffic goes through the egress proxy when one is available, so connections to
 * private or metadata addresses are refused at connect time too. Credentials are dropped when a
 * redirect leaves the original origin. Cookies set by responses persist for the client's lifetime.
 */
export class ApiRequest {
  private disposed = false;

  constructor(
    private readonly adapter: ApiRequestAdapter,
    private readonly policy: NetworkPolicy | null,
    private readonly defaults: { timeout: number; maxRedirects: number },
    private readonly jar: ApiCookieJar | null = null,
  ) {}

  get(url: string, options: Omit<ApiRequestOptions, 'method'> = {}): Promise<ApiResponse> {
    return this.fetch(url, { ...options, method: 'GET' });
  }
  head(url: string, options: Omit<ApiRequestOptions, 'method'> = {}): Promise<ApiResponse> {
    return this.fetch(url, { ...options, method: 'HEAD' });
  }
  post(url: string, options: Omit<ApiRequestOptions, 'method'> = {}): Promise<ApiResponse> {
    return this.fetch(url, { ...options, method: 'POST' });
  }
  put(url: string, options: Omit<ApiRequestOptions, 'method'> = {}): Promise<ApiResponse> {
    return this.fetch(url, { ...options, method: 'PUT' });
  }
  patch(url: string, options: Omit<ApiRequestOptions, 'method'> = {}): Promise<ApiResponse> {
    return this.fetch(url, { ...options, method: 'PATCH' });
  }
  delete(url: string, options: Omit<ApiRequestOptions, 'method'> = {}): Promise<ApiResponse> {
    return this.fetch(url, { ...options, method: 'DELETE' });
  }

  async fetch(input: string, options: ApiRequestOptions = {}): Promise<ApiResponse> {
    if (this.disposed) throw new ValidationError('This API request client has been disposed');
    let url = buildUrl(input, options.params);
    let method = (options.method ?? 'GET').toUpperCase();
    if (!/^[A-Z]+$/.test(method)) throw new ValidationError(`Invalid HTTP method "${options.method}"`);
    let headers: Record<string, string> = lowerKeys(options.headers ?? {});
    let body = encodeBody(options, headers);
    const maxRedirects = options.maxRedirects ?? this.defaults.maxRedirects;
    const timeout = options.timeout ?? this.defaults.timeout;
    const maxBytes = options.maxBytes ?? 50 * 1024 * 1024;
    const originalOrigin = new URL(url).origin;
    const chain: string[] = [];
    const deadline = Date.now() + timeout;
    for (;;) {
      await this.check(url);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new TimeoutError(`Request to ${redactUrl(url)} timed out after ${timeout}ms`, { details: { timeout } });
      let hopHeaders = headers;
      if (this.jar) {
        // The external jar is authoritative: drop what the engine client remembered, send the jar's cookies.
        await this.adapter.clearCookies();
        const cookie = await this.jar.header(url);
        if (cookie) hopHeaders = { ...headers, cookie: headers['cookie'] ? `${headers['cookie']}; ${cookie}` : cookie };
      }
      const req: Parameters<ApiRequestAdapter['fetch']>[1] = { method, headers: hopHeaders, timeout: remaining, maxRedirects: 0 };
      if (body !== undefined) req.data = body;
      let res: Awaited<ReturnType<ApiRequestAdapter['fetch']>>;
      try {
        res = await this.adapter.fetch(url, req);
      } catch (error) {
        const message = (error as Error).message ?? String(error);
        if (/timeout/i.test(message))
          throw new TimeoutError(`Request to ${redactUrl(url)} timed out after ${timeout}ms`, { cause: error, details: { timeout } });
        if (/ERR_TUNNEL|403 Forbidden|tunnel/i.test(message))
          throw new SecurityError(`Request to ${redactUrl(url)} was blocked by the network policy`, { cause: error });
        throw new NavigationError(`Request to ${redactUrl(url)} failed: ${message.split('\n')[0]}`, { cause: error });
      }
      if (this.jar && res.headers['set-cookie']) await this.jar.store(url, res.headers['set-cookie'].split('\n').filter(Boolean));
      const location = res.headers['location'];
      if (REDIRECT.has(res.status) && location) {
        if (chain.length >= maxRedirects) {
          if (maxRedirects === 0) return toResponse(res, chain, maxBytes);
          throw new NavigationError(`Too many redirects (more than ${maxRedirects}) for ${redactUrl(input)}`, { details: { maxRedirects } });
        }
        chain.push(redactUrl(url));
        const next = new URL(location, url).toString();
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          if (method !== 'HEAD') method = 'GET';
          body = undefined;
          headers = withoutKeys(headers, ['content-type', 'content-length']);
        }
        if (new URL(next).origin !== originalOrigin) headers = withoutKeys(headers, CREDENTIAL_HEADERS);
        url = next;
        continue;
      }
      return toResponse(res, chain, maxBytes);
    }
  }

  /** Cookies this client would send to `urls` (all cookies when omitted). Treat as secrets. */
  async cookies(urls?: string | string[]): Promise<Cookie[]> {
    this.assertActive();
    if (this.jar) throw new ValidationError('This client shares its cookies with a browser context; use context.cookies()');
    return this.adapter.cookies(urls === undefined ? undefined : Array.isArray(urls) ? urls : [urls]);
  }

  /** Adds cookies (each needs `url`, or `domain` and `path`). */
  async addCookies(cookies: CookieInput[]): Promise<void> {
    this.assertActive();
    if (this.jar) throw new ValidationError('This client shares its cookies with a browser context; use context.addCookies()');
    await this.adapter.addCookies(cookies);
  }

  /** Removes all cookies, or those matching the filter. */
  async clearCookies(filter?: CookieFilter): Promise<void> {
    this.assertActive();
    if (this.jar) throw new ValidationError('This client shares its cookies with a browser context; use context.clearCookies()');
    await this.adapter.clearCookies(filter);
  }

  private assertActive(): void {
    if (this.disposed) throw new ValidationError('This API request client has been disposed');
  }

  /** Cookies (and empty origins) accumulated by this client. Treat as a secret. */
  storageState(): Promise<StorageState> {
    return this.adapter.storageState();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.adapter.dispose();
  }

  private async check(url: string): Promise<void> {
    if (!/^https?:/i.test(url)) throw new SecurityError(`Only http(s) URLs are allowed: ${redactUrl(url)}`);
    if (!this.policy) return;
    const decision = await this.policy.checkUrlResolved(url);
    if (!decision.allowed) {
      throw new SecurityError(`Request to ${redactUrl(url)} blocked by network policy: ${decision.reason ?? 'not allowed'}`, {
        details: { url: redactUrl(url), reason: decision.reason },
      });
    }
  }
}

function buildUrl(input: string, params: ApiRequestOptions['params']): string {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    throw new ValidationError(`Invalid URL: ${redactUrl(String(input))}`);
  }
  for (const [k, v] of Object.entries(params ?? {})) u.searchParams.append(k, String(v));
  return u.toString();
}

function lowerKeys(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (typeof v !== 'string' || /[\r\n]/.test(k + v)) throw new ValidationError(`Invalid header ${JSON.stringify(k)}`);
    out[k.toLowerCase()] = v;
  }
  return out;
}

function withoutKeys(h: Record<string, string>, keys: string[]): Record<string, string> {
  const out = { ...h };
  for (const k of keys) delete out[k];
  return out;
}

function encodeBody(o: ApiRequestOptions, headers: Record<string, string>): string | Buffer | undefined {
  const set = [o.data !== undefined, o.json !== undefined, o.form !== undefined].filter(Boolean).length;
  if (set > 1) throw new ValidationError('Use only one of data, json and form');
  if (o.json !== undefined) {
    headers['content-type'] ??= 'application/json';
    return JSON.stringify(o.json);
  }
  if (o.form !== undefined) {
    headers['content-type'] ??= 'application/x-www-form-urlencoded';
    return new URLSearchParams(Object.entries(o.form).map(([k, v]) => [k, String(v)])).toString();
  }
  return o.data;
}

function toResponse(res: Awaited<ReturnType<ApiRequestAdapter['fetch']>>, chain: string[], maxBytes: number): ApiResponse {
  if (res.body.byteLength > maxBytes) throw new ValidationError(`Response body exceeds ${maxBytes} bytes`, { details: { bytes: res.body.byteLength } });
  const body = res.body;
  return {
    url: res.url,
    status: res.status,
    statusText: res.statusText,
    ok: res.status >= 200 && res.status < 300,
    headers: res.headers,
    body,
    redirectChain: chain,
    text: () => body.toString('utf8'),
    json: <T>() => JSON.parse(body.toString('utf8')) as T,
  };
}

/** A parsed Set-Cookie line: a cookie to store, or a deletion (expired / Max-Age <= 0). */
export type ParsedSetCookie = { kind: 'set'; cookie: Cookie } | { kind: 'delete'; name: string; domain: string; path: string };

/**
 * Parses one Set-Cookie header line for `requestUrl` (RFC 6265 storage model). Returns null for
 * cookies a browser would reject: malformed, a Domain the request host does not domain-match
 * (cookie injection), or `Secure` from a non-HTTPS origin other than localhost.
 */
export function parseSetCookie(line: string, requestUrl: string, now = Date.now()): ParsedSetCookie | null {
  const url = new URL(requestUrl);
  const host = url.hostname.toLowerCase();
  const [pair, ...attrs] = line.split(';');
  const eq = pair?.indexOf('=') ?? -1;
  if (!pair || eq <= 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!name || /[\s=;,]/.test(name)) return null;
  let domain = host;
  let hostOnly = true;
  let path = defaultPath(url.pathname);
  let expires = -1;
  let maxAge: number | null = null;
  let secure = false;
  let httpOnly = false;
  let sameSite: Cookie['sameSite'] = 'Lax';
  for (const raw of attrs) {
    const i = raw.indexOf('=');
    const key = (i < 0 ? raw : raw.slice(0, i)).trim().toLowerCase();
    const val = i < 0 ? '' : raw.slice(i + 1).trim();
    if (key === 'domain' && val) {
      const d = val.replace(/^\./, '').toLowerCase();
      if (host !== d && !host.endsWith(`.${d}`)) return null;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host) && host !== d) return null;
      domain = d;
      hostOnly = false;
    } else if (key === 'path' && val.startsWith('/')) path = val;
    else if (key === 'expires') {
      const t = Date.parse(val);
      if (!Number.isNaN(t)) expires = Math.floor(t / 1000);
    } else if (key === 'max-age' && /^-?\d+$/.test(val)) maxAge = Number(val);
    else if (key === 'secure') secure = true;
    else if (key === 'httponly') httpOnly = true;
    else if (key === 'samesite') {
      const v = val.toLowerCase();
      sameSite = v === 'strict' ? 'Strict' : v === 'none' ? 'None' : 'Lax';
    }
  }
  if (secure && url.protocol !== 'https:' && host !== 'localhost' && host !== '127.0.0.1') return null;
  if (maxAge !== null) expires = maxAge <= 0 ? 0 : Math.floor(now / 1000) + maxAge;
  const cookieDomain = hostOnly ? domain : `.${domain}`;
  if (expires !== -1 && expires * 1000 <= now) return { kind: 'delete', name, domain: cookieDomain, path };
  return { kind: 'set', cookie: { name, value, domain: cookieDomain, path, expires, httpOnly, secure, sameSite } };
}

function defaultPath(pathname: string): string {
  if (!pathname.startsWith('/') || pathname === '/') return '/';
  const i = pathname.lastIndexOf('/');
  return i <= 0 ? '/' : pathname.slice(0, i);
}
