import { SessionError, VERSION, ValidationError, isPlainObject } from '@dream_engine/core';
import type { BrowserSession } from '@dream_engine/browser';
import type { ToolRegistry } from '@dream_engine/agent';
import type { JobHandler, ServerBackend } from '@dream_engine/server';
import type { WorkflowDefinition } from '@dream_engine/workflow';
import type { LocalRuntime } from './local.js';
import { runPageAction, PAGE_ACTION_NAMES } from './page-actions.js';

function str(v: unknown, name: string): string {
  if (typeof v !== 'string' || !v) throw new ValidationError(`"${name}" must be a non-empty string`);
  return v;
}

/** Implements the hosted server API on top of a local runtime, isolating sessions per token owner. */
export class LocalServerBackend implements ServerBackend {
  constructor(
    private readonly runtime: LocalRuntime,
    private readonly tools: ToolRegistry,
  ) {}

  private session(owner: string, id: string): BrowserSession {
    return this.runtime.sessions.get(id, owner);
  }

  async info(): Promise<Record<string, unknown>> {
    const c = this.runtime.config;
    return {
      name: 'bashirweb',
      version: VERSION,
      engines: this.runtime.browsers.detectEngines().map((e) => ({ engine: e.engine, available: e.source !== 'missing' })),
      search: { mode: c.search.mode, sources: this.runtime.search.listSources() },
      limits: { maxSessionsPerToken: c.server.maxSessionsPerToken, maxJobsPerToken: c.server.maxJobsPerToken, rateLimit: c.server.rateLimit },
      pageActions: PAGE_ACTION_NAMES,
      security: { approval: { mode: c.security.approval.mode, guardSelectors: c.security.approval.guardSelectors } },
      network: { allowPrivateNetwork: c.network.allowPrivateNetwork, allowedHosts: c.network.allowedHosts, blockedHosts: c.network.blockedHosts },
    };
  }

  health() {
    return this.runtime.health();
  }

  async indexStats(_owner: string): Promise<unknown> {
    return this.runtime.search.stats();
  }

  async search(_owner: string, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const { query, ...options } = body;
    return this.runtime.search.search(str(query, 'query'), { ...(options as object), signal });
  }

  async searchSuggest(_owner: string, body: Record<string, unknown>): Promise<unknown> {
    const prefix = (body['prefix'] as string | undefined) ?? '';
    const limit = Number(body['limit'] ?? 8) || 8;
    return this.runtime.search.suggest(prefix, limit);
  }

  async searchHistory(_owner: string, body: Record<string, unknown>): Promise<unknown> {
    const limit = Number(body['limit'] ?? 20) || 20;
    return this.runtime.search.searchHistory(limit);
  }

  async extract(_owner: string, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const url = str(body['url'], 'url');
    const format = (body['format'] as string | undefined) ?? 'json';
    if (!['text', 'markdown', 'html', 'json'].includes(format)) throw new ValidationError('format must be text, markdown, html or json');
    if (body['render']) {
      const page = await this.runtime.openPage(url);
      try {
        return format === 'json' ? await page.extract({ format: 'json' }) : { content: await page.extract({ format: format as 'text' }) };
      } finally {
        await page.close();
      }
    }
    // Same path as the CLI and the web_extract tool: network policy, robots.txt, status and content-type checks.
    const res = await this.runtime.search.fetchDocument(url, { signal });
    const doc = res.document;
    const meta = { url: res.url, status: res.status, fetchedAt: res.fetchedAt, truncated: res.truncated };
    if (format === 'json') return { ...doc, fetch: meta };
    return { ...meta, content: format === 'text' ? doc.text : format === 'markdown' ? doc.markdown : doc.html };
  }

  crawlJob(_owner: string, body: Record<string, unknown>): JobHandler {
    const seeds = body['seeds'];
    if (!Array.isArray(seeds) || seeds.length === 0 || !seeds.every((s) => typeof s === 'string'))
      throw new ValidationError('"seeds" must be a non-empty array of URLs');
    const allowed = ['maxDepth', 'maxPages', 'concurrency', 'perDomainDelay', 'sameSite', 'useSitemaps', 'include', 'exclude', 'index', 'render'];
    for (const k of Object.keys(body)) if (k !== 'seeds' && !allowed.includes(k)) throw new ValidationError(`Unknown crawl option "${k}"`);
    // Hosted callers cannot disable robots.txt.
    return async ({ signal, progress }) => {
      const job = this.runtime.search.crawl({ ...(body as object), seeds: seeds as string[], respectRobots: true, signal });
      const timer = setInterval(() => progress(job.progress()), 500);
      try {
        const report = await job.done;
        const { pages, ...summary } = report;
        return { ...summary, pages: pages.slice(0, 500) };
      } finally {
        clearInterval(timer);
      }
    };
  }

  workflowJob(owner: string, body: Record<string, unknown>): JobHandler {
    const def = body['definition'] ?? body['id'];
    if (!def || (typeof def !== 'string' && !isPlainObject(def))) throw new ValidationError('Provide "definition" (object) or "id" (saved workflow)');
    if (typeof def === 'object') {
      const v = this.runtime.workflows.validate(def);
      if (!v.valid) throw new ValidationError(`Invalid workflow: ${v.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    }
    const inputs = isPlainObject(body['inputs']) ? body['inputs'] : {};
    const sessionId = typeof body['session'] === 'string' ? body['session'] : undefined;
    return async ({ signal }) => {
      const { run } = await this.runtime.startWorkflow(def as string | WorkflowDefinition, {
        inputs,
        signal,
        owner,
        ...(sessionId ? { session: this.session(owner, sessionId) } : {}),
      });
      const record = await run.done;
      const { definition: _d, ...rest } = record;
      return rest;
    };
  }

  async createSession(owner: string, body: Record<string, unknown>): Promise<unknown> {
    const s = await this.runtime.sessions.create({
      owner,
      ...(typeof body['name'] === 'string' ? { name: body['name'] } : {}),
      ...(typeof body['ttl'] === 'number' ? { ttl: body['ttl'] } : {}),
      ...(typeof body['idleTimeout'] === 'number' ? { idleTimeout: body['idleTimeout'] } : {}),
    });
    return s.info(false);
  }

  async listSessions(owner: string): Promise<unknown[]> {
    return this.runtime.sessions.list(owner);
  }

  async getSession(owner: string, id: string): Promise<unknown> {
    return this.session(owner, id).info(false);
  }

  async destroySession(owner: string, id: string): Promise<void> {
    this.session(owner, id);
    await this.runtime.sessions.destroy(id, { owner });
  }

  async newPage(owner: string, sessionId: string, body: Record<string, unknown>): Promise<unknown> {
    const session = this.session(owner, sessionId);
    if (session.pages().length >= 20) throw new SessionError('Too many open pages in this session (max 20)');
    const page = await session.newPage();
    let navigation = null;
    if (typeof body['url'] === 'string') navigation = await page.goto(body['url']);
    return { pageId: page.id, url: page.url(), navigation };
  }

  async closePage(owner: string, sessionId: string, pageId: string): Promise<void> {
    await this.session(owner, sessionId).getPage(pageId).close();
  }

  async pageAction(owner: string, sessionId: string, pageId: string, action: string, args: Record<string, unknown>): Promise<unknown> {
    const session = this.session(owner, sessionId);
    session.assertActive();
    session.touch();
    return runPageAction(session.getPage(pageId), action, args);
  }

  listTools(): unknown[] {
    return this.tools.list();
  }

  callTool(owner: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    return this.tools.call(name, args, { owner, signal });
  }

  close(): Promise<void> {
    return this.runtime.close();
  }
}
