import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ConfigurationError,
  RuntimeError,
  VERSION,
  ValidationError,
  createId,
  isPlainObject,
  redactUrl,
  serializeError,
  silentLogger,
  toBashirWebError,
  type BashirWebConfig,
  type Logger,
} from '@dream_engine/core';
import { isLoopbackHost } from './util.js';
import { JobQueue, type JobHandler } from './queue.js';
import { RateLimiter, authenticate, readJson, route, sendJson, statusFor, type RequestContext, type Route } from './http.js';
import { JobProgressStream } from './ws.js';

/** Operations the server exposes. The `bashirweb` package implements this with the local runtime. */
export interface ServerBackend {
  info(): Promise<Record<string, unknown>>;
  health(): Promise<{ status: 'ok' | 'degraded' | 'error'; checks: Record<string, unknown> }>;
  search(owner: string, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  searchSuggest(owner: string, body: Record<string, unknown>): Promise<unknown>;
  searchHistory(owner: string, body: Record<string, unknown>): Promise<unknown>;
  extract(owner: string, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  crawlJob(owner: string, body: Record<string, unknown>): JobHandler;
  workflowJob(owner: string, body: Record<string, unknown>): JobHandler;
  createSession(owner: string, body: Record<string, unknown>): Promise<unknown>;
  listSessions(owner: string): Promise<unknown[]>;
  getSession(owner: string, id: string): Promise<unknown>;
  destroySession(owner: string, id: string): Promise<void>;
  newPage(owner: string, sessionId: string, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  closePage(owner: string, sessionId: string, pageId: string): Promise<void>;
  pageAction(owner: string, sessionId: string, pageId: string, action: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  /** Search index statistics (document, duplicate and domain counts; backend). */
  indexStats(owner: string): Promise<unknown>;
  listTools(): unknown[];
  callTool(owner: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
}

export interface ServerOptions {
  config: BashirWebConfig;
  backend: ServerBackend;
  logger?: Logger;
  /** Optional handler for non-API paths (e.g. the dashboard's static files). Return true when handled. */
  staticHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
}

function obj(v: unknown): Record<string, unknown> {
  if (!isPlainObject(v)) throw new ValidationError('Request body must be a JSON object');
  return v;
}

/** Hosted BashirWeb HTTP API. */
export class BashirWebServer {
  readonly queue: JobQueue;
  private readonly server: Server;
  private readonly limiter: RateLimiter;
  private readonly routes: Route[];
  private readonly logger: Logger;
  private readonly startedAt = Date.now();
  private readonly stream: JobProgressStream;
  private requests = 0;

  constructor(private readonly options: ServerOptions) {
    const s = options.config.server;
    this.logger = options.logger ?? silentLogger;
    if (s.tokens.length === 0 && !isLoopbackHost(s.host)) {
      throw new ConfigurationError(`Refusing to bind ${s.host} without authentication tokens`, {
        hint: 'Set server.tokens (or BASHIRWEB_SERVER_TOKENS) or bind to 127.0.0.1.',
      });
    }
    this.queue = new JobQueue({ concurrency: s.workerConcurrency, maxJobsPerOwner: s.maxJobsPerToken });
    this.limiter = new RateLimiter(s.rateLimit.windowMs, s.rateLimit.max);
    this.routes = this.buildRoutes();
    this.server = createServer((req, res) => void this.dispatch(req, res));
    this.server.requestTimeout = 15 * 60_000;
    this.server.headersTimeout = 30_000;
    this.stream = new JobProgressStream(this.server, { tokens: s.tokens, logger: this.logger }, this.queue);
  }

  private buildRoutes(): Route[] {
    const b = this.options.backend;
    const q = this.queue;
    return [
      route(
        'GET',
        '/health',
        async (c) => {
          const h = await b.health();
          const base = { status: h.status, version: VERSION, uptimeMs: Date.now() - this.startedAt };
          // Liveness is public (for load balancers); internals such as paths are only shown to authenticated callers.
          if (!c.authenticated) return base;
          return { ...base, checks: h.checks, queue: q.stats() };
        },
        { auth: false },
      ),
      route('GET', '/v1/info', async () => ({ ...(await b.info()), version: VERSION })),
      route('POST', '/v1/search', async (c) => b.search(c.owner, obj(c.body), c.signal)),
      route('GET', '/v1/search/suggest', async (c) =>
        b.searchSuggest(c.owner, { prefix: c.query.get('prefix') ?? '', limit: Number(c.query.get('limit') ?? 8) || 8 }),
      ),
      route('GET', '/v1/search/history', async (c) => b.searchHistory(c.owner, { limit: Number(c.query.get('limit') ?? 20) || 20 })),
      route('POST', '/v1/extract', async (c) => b.extract(c.owner, obj(c.body), c.signal)),
      route('POST', '/v1/crawl', async (c) => q.enqueue(c.owner, 'crawl', b.crawlJob(c.owner, obj(c.body))), { status: 202 }),
      route('POST', '/v1/workflows/run', async (c) => q.enqueue(c.owner, 'workflow', b.workflowJob(c.owner, obj(c.body))), { status: 202 }),
      route('GET', '/v1/jobs', async (c) => ({ jobs: q.list(c.owner) })),
      route('GET', '/v1/jobs/:id', async (c) => {
        const wait = Math.min(Number(c.query.get('wait') ?? 0) || 0, 60_000);
        let job = q.get(c.params['id']!, c.owner);
        if (!job) throw new RuntimeError('Job not found');
        if (wait > 0 && (job.status === 'queued' || job.status === 'running')) {
          // Long-poll: resolve when the job finishes, the wait elapses or the client disconnects.
          // The timer is always cleared so finished polls never keep the process alive.
          let timer: NodeJS.Timeout | undefined;
          let onAbort: (() => void) | undefined;
          try {
            await Promise.race([
              q.wait(job.id),
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, wait);
                onAbort = () => resolve();
                c.signal.addEventListener('abort', onAbort, { once: true });
              }),
            ]);
          } finally {
            clearTimeout(timer);
            if (onAbort) c.signal.removeEventListener('abort', onAbort);
          }
          job = q.get(job.id, c.owner)!;
        }
        return job;
      }),
      route('DELETE', '/v1/jobs/:id', async (c) => {
        if (!q.cancel(c.params['id']!, c.owner)) throw new RuntimeError('Job not found or already finished');
        return { cancelled: true };
      }),
      route(
        'POST',
        '/v1/sessions',
        async (c) => {
          const list = await b.listSessions(c.owner);
          if (list.length >= this.options.config.server.maxSessionsPerToken)
            throw new RuntimeError(`Session quota exceeded (max ${this.options.config.server.maxSessionsPerToken})`);
          return b.createSession(c.owner, obj(c.body));
        },
        { status: 201 },
      ),
      route('GET', '/v1/sessions', async (c) => ({ sessions: await b.listSessions(c.owner) })),
      route('GET', '/v1/sessions/:id', async (c) => b.getSession(c.owner, c.params['id']!)),
      route('DELETE', '/v1/sessions/:id', async (c) => {
        await b.destroySession(c.owner, c.params['id']!);
        return { destroyed: true };
      }),
      route('POST', '/v1/sessions/:id/pages', async (c) => b.newPage(c.owner, c.params['id']!, obj(c.body), c.signal), { status: 201 }),
      route('DELETE', '/v1/sessions/:id/pages/:pageId', async (c) => {
        await b.closePage(c.owner, c.params['id']!, c.params['pageId']!);
        return { closed: true };
      }),
      route('POST', '/v1/sessions/:id/pages/:pageId/actions', async (c) => {
        const body = obj(c.body);
        if (typeof body['action'] !== 'string') throw new ValidationError('action is required');
        const args = body['args'] === undefined ? {} : obj(body['args']);
        return { result: await b.pageAction(c.owner, c.params['id']!, c.params['pageId']!, body['action'], args, c.signal) };
      }),
      route('GET', '/v1/index/stats', async (c) => b.indexStats(c.owner)),
      route('GET', '/v1/tools', async () => ({ tools: b.listTools() })),
      route('POST', '/v1/tools/:name', async (c) => b.callTool(c.owner, c.params['name']!, obj(c.body), c.signal)),
    ];
  }

  private cors(req: IncomingMessage): Record<string, string> {
    const origin = req.headers.origin;
    const allowed = this.options.config.server.corsOrigins;
    if (!origin || !(allowed.includes('*') || allowed.includes(origin))) return {};
    return {
      'access-control-allow-origin': allowed.includes('*') ? '*' : origin,
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
      vary: 'Origin',
    };
  }

  private async dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.requests++;
    const requestId = createId('req');
    const started = Date.now();
    const cors = this.cors(req);
    const headers = { 'x-request-id': requestId, ...cors };
    const url = new URL(req.url ?? '/', 'http://localhost');
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, headers).end();
        return;
      }
      const match = this.routes.find((r) => r.method === req.method && r.pattern.test(url.pathname));
      if (!match) {
        if (req.method === 'GET' && this.options.staticHandler && (await this.options.staticHandler(req, res))) return;
        const exists = this.routes.some((r) => r.pattern.test(url.pathname));
        sendJson(
          res,
          exists ? 405 : 404,
          { error: { name: 'NotFound', code: 'VALIDATION', message: exists ? 'Method not allowed' : 'Not found', retryable: false } },
          headers,
        );
        return;
      }
      let owner = 'local';
      const tokens = this.options.config.server.tokens;
      const presented = tokens.length > 0 ? authenticate(req.headers.authorization, tokens) : null;
      const authenticated = tokens.length === 0 || presented !== null;
      if (match.auth && tokens.length > 0) {
        const o = presented;
        if (!o) {
          sendJson(
            res,
            401,
            { error: { name: 'Unauthorized', code: 'SECURITY', message: 'Missing or invalid bearer token', retryable: false } },
            { ...headers, 'www-authenticate': 'Bearer' },
          );
          return;
        }
        owner = o;
      }
      if (match.auth) {
        const key = tokens.length ? owner : (req.socket.remoteAddress ?? 'unknown');
        const rl = this.limiter.check(key);
        Object.assign(headers, { 'x-ratelimit-remaining': String(rl.remaining) });
        if (!rl.allowed) {
          sendJson(
            res,
            429,
            { error: { name: 'RateLimited', code: 'RUNTIME', message: 'Rate limit exceeded', retryable: true } },
            { ...headers, 'retry-after': String(Math.ceil(rl.resetMs / 1000)) },
          );
          return;
        }
      }
      const m = match.pattern.exec(url.pathname)!;
      const params: Record<string, string> = {};
      match.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1] ?? '')));
      const body = req.method === 'POST' ? await readJson(req) : {};
      const ctx: RequestContext = { req, params, query: url.searchParams, body, owner, authenticated, signal: controller.signal, requestId };
      const result = await match.handler(ctx);
      sendJson(res, match.status ?? 200, result, headers);
      this.logger.debug('request', { requestId, method: req.method, path: redactUrl(url.pathname), status: match.status ?? 200, ms: Date.now() - started });
    } catch (error) {
      const e = toBashirWebError(error);
      const status = statusFor(e);
      if (status >= 500) this.logger.warn('request failed', { requestId, path: url.pathname, error: e.message });
      if (!res.headersSent) sendJson(res, status, { error: serializeError(e) }, headers);
      else res.end();
    }
  }

  async listen(): Promise<{ host: string; port: number; url: string }> {
    const { host, port } = this.options.config.server;
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
    const addr = this.server.address() as AddressInfo;
    const shownHost = addr.address.includes(':') ? `[${addr.address}]` : addr.address;
    if (this.options.config.server.tokens.length === 0)
      this.logger.warn('Server running WITHOUT authentication (loopback only). Configure server.tokens for any shared use.');
    return { host: addr.address, port: addr.port, url: `http://${shownHost}:${addr.port}` };
  }

  stats(): { uptimeMs: number; requests: number; queue: ReturnType<JobQueue['stats']> } {
    return { uptimeMs: Date.now() - this.startedAt, requests: this.requests, queue: this.queue.stats() };
  }

  async close(): Promise<void> {
    await this.stream.close();
    await this.queue.close();
    await new Promise<void>((resolve) => {
      this.server.closeIdleConnections();
      this.server.close(() => resolve());
      setTimeout(() => {
        this.server.closeAllConnections();
      }, 5000).unref();
    });
    await this.options.backend.close();
  }
}
