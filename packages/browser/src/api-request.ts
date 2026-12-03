import { NavigationError, SecurityError, TimeoutError, ValidationError, redactUrl } from '@bashirweb/core';
import type { NetworkPolicy } from '@bashirweb/security';
import type { ApiRequestAdapter, StorageState } from './adapter/types.js';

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
      const req: Parameters<ApiRequestAdapter['fetch']>[1] = { method, headers, timeout: remaining, maxRedirects: 0 };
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
