import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ValidationError, type BashirWebError, type ErrorCode } from '@dream_engine/core';

export const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION: 400,
  CONFIGURATION: 400,
  SESSION: 404,
  ELEMENT_NOT_FOUND: 422,
  AMBIGUOUS_ELEMENT: 409,
  INTERACTION: 422,
  APPROVAL_REQUIRED: 403,
  SECURITY: 403,
  TIMEOUT: 504,
  NAVIGATION: 502,
  BROWSER_LAUNCH: 503,
  BROWSER_CONNECTION: 503,
  SEARCH: 502,
  CRAWL: 502,
  EXTRACTION: 500,
  WORKFLOW: 422,
  CANCELLED: 409,
  RUNTIME: 500,
  ASSERT: 422,
  TEST: 500,
};

export function statusFor(error: BashirWebError): number {
  if (error.code === 'RUNTIME' && /quota|rate limit/i.test(error.message)) return 429;
  if (error.code === 'RUNTIME' && /not found/i.test(error.message)) return 404;
  return STATUS_BY_CODE[error.code] ?? 500;
}

/** Reads a JSON body with a size limit. */
export async function readJson(req: IncomingMessage, limit = 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new ValidationError(`Request body exceeds ${limit} bytes`);
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  const ct = req.headers['content-type'] ?? '';
  if (!ct.includes('application/json')) throw new ValidationError('Content-Type must be application/json');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new ValidationError('Request body is not valid JSON');
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

/** Constant-time token check. Returns the owner id (hash prefix) of the matching token, or null. */
export function authenticate(header: string | undefined, tokens: string[]): string | null {
  if (!header?.startsWith('Bearer ')) return null;
  const given = createHash('sha256').update(header.slice(7).trim()).digest();
  for (const t of tokens) {
    const expected = createHash('sha256').update(t).digest();
    if (timingSafeEqual(given, expected)) return `tok_${expected.toString('hex').slice(0, 16)}`;
  }
  return null;
}

/** Sliding-window rate limiter keyed by caller. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly windowMs: number,
    private readonly max: number,
  ) {}

  check(key: string, now = Date.now()): { allowed: boolean; remaining: number; resetMs: number } {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const allowed = list.length < this.max;
    if (allowed) list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
    return { allowed, remaining: Math.max(0, this.max - list.length), resetMs: list.length ? this.windowMs - (now - list[0]!) : 0 };
  }
}

export interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  auth: boolean;
  handler: (ctx: RequestContext) => Promise<unknown>;
  /** Status for successful responses (default 200). */
  status?: number;
}

export interface RequestContext {
  req: IncomingMessage;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  owner: string;
  /** True when a valid token was presented, or when the server runs without tokens (loopback only). */
  authenticated: boolean;
  signal: AbortSignal;
  requestId: string;
}

/** Compiles `/v1/sessions/:id` style paths. */
export function route(method: string, path: string, handler: Route['handler'], options: { auth?: boolean; status?: number } = {}): Route {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/:([a-zA-Z]+)/g, (_, k: string) => (keys.push(k), '([^/]+)'))}$`);
  return { method, pattern, keys, handler, auth: options.auth ?? true, ...(options.status ? { status: options.status } : {}) };
}
