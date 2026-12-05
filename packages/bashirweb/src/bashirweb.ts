import {
  ConfigurationError,
  EventBus,
  REDACTED,
  redactUrl,
  VERSION,
  configFromEnv,
  findConfigFile,
  loadConfigFile,
  resolveConfig,
  type BashirWebConfig,
  type BashirWebUserConfig,
  type Logger,
} from '@dream_engine/core';
import { loginTo } from '@dream_engine/browser';
import type {
  ArtifactManager,
  BashirBrowser,
  BashirPage,
  BrowserManager,
  BrowserSession,
  DeviceDescriptor,
  LaunchConfig,
  CreateSessionOptions,
  LoginOptions,
  LoginResult,
} from '@dream_engine/browser';
import type { CrawlOptions, CrawlReport, CrawlJob, SearchOptions, SearchResponse, IndexQueryResult } from '@dream_engine/search';
import type { ApprovalHandler } from '@dream_engine/security';
import type { ExtractedDocument } from '@dream_engine/extraction';
import type { WorkflowDefinition, WorkflowRunRecord, RunOptions, ValidationResult } from '@dream_engine/workflow';
import {
  McpServer,
  AgentEngine,
  TaskStore,
  createLocalModel,
  type AgentResult,
  type LocalModelClient,
  type ToolInfo,
  type ToolRegistry,
  ResourceRegistry,
  PromptRegistry,
} from '@dream_engine/agent';
import { validateWorkflow } from '@dream_engine/workflow';
import { LocalRuntime } from './local.js';
import { RemoteClient, RemotePage, RemoteSession, type WebPage } from './remote.js';
import { createAgentTools } from './tools.js';

export interface BashirWebOptions {
  /** "local" (default) runs browsers in this process; "remote" talks to a BashirWeb server. */
  runtime?: 'local' | 'remote';
  /** Remote server URL (remote runtime). */
  endpoint?: string;
  /** Bearer token for the remote server. */
  token?: string;
  /** Programmatic configuration (highest precedence). */
  config?: BashirWebUserConfig;
  /** Path to a config file, or false to skip discovery. Default: discover bashirweb.config.* in cwd. */
  configFile?: string | false;
  /** Read BASHIRWEB_* environment variables (default true). */
  env?: boolean;
  /** Called when a consequential action needs approval (used when security.approval.mode is "prompt"). */
  approvalHandler?: ApprovalHandler;
  logger?: Logger;
}

export interface HealthReport {
  status: 'ok' | 'degraded' | 'error';
  runtime: 'local' | 'remote';
  version: string;
  checks: Record<string, unknown>;
}

/**
 * The BashirWeb SDK entry point. One API for local and remote runtimes.
 *
 * ```ts
 * const bw = await new BashirWeb().initialize();
 * const page = await bw.open('https://example.com');
 * await page.smart.click('More information');
 * await bw.shutdown();
 * ```
 */
export class BashirWeb {
  readonly events = new EventBus();
  private config: BashirWebConfig | null = null;
  private localRuntime: LocalRuntime | null = null;
  private remote: RemoteClient | null = null;
  private toolRegistry: ToolRegistry | null = null;
  private initializing: Promise<this> | null = null;
  private readonly openRemotePages = new Set<RemotePage>();

  private aiClient: LocalModelClient | null = null;
  private agentEngineInstance: AgentEngine | null = null;

  constructor(private readonly options: BashirWebOptions = {}) {}

  /** Resolves configuration and prepares the runtime. Safe to call more than once. */
  initialize(): Promise<this> {
    this.initializing ??= this.doInitialize().catch((error: unknown) => {
      this.initializing = null;
      throw error;
    });
    return this.initializing;
  }

  private async doInitialize(): Promise<this> {
    const o = this.options;
    const file = o.configFile === false ? undefined : (o.configFile ?? findConfigFile());
    const fileConfig = file ? await loadConfigFile(file) : undefined;
    const runtimeLayer: BashirWebUserConfig = {
      runtime: { ...(o.runtime ? { mode: o.runtime } : {}), ...(o.endpoint ? { endpoint: o.endpoint } : {}), ...(o.token ? { token: o.token } : {}) },
    };
    this.config = resolveConfig(fileConfig, o.env === false ? undefined : configFromEnv(), o.config, runtimeLayer);
    if (this.config.runtime.mode === 'remote') {
      this.remote = new RemoteClient(this.config.runtime.endpoint!, this.config.runtime.token);
    } else {
      this.localRuntime = new LocalRuntime({
        config: this.config,
        events: this.events,
        ...(o.logger ? { logger: o.logger } : {}),
        ...(o.approvalHandler ? { approvalHandler: o.approvalHandler } : {}),
      });
    }
    return this;
  }

  private ready(): BashirWebConfig {
    if (!this.config) throw new ConfigurationError('BashirWeb is not initialized; call `await bw.initialize()` first');
    return this.config;
  }

  get runtime(): 'local' | 'remote' {
    return this.ready().runtime.mode;
  }

  /** The full local runtime (browser manager, sessions, search service, workflow engine). Local runtime only. */
  get local(): LocalRuntime {
    this.ready();
    if (!this.localRuntime) throw new ConfigurationError('This feature is only available with runtime "local"');
    return this.localRuntime;
  }

  private get client(): RemoteClient {
    this.ready();
    if (!this.remote) throw new ConfigurationError('Not a remote runtime');
    return this.remote;
  }

  /** Resolved configuration with secrets redacted. */
  getConfig(): BashirWebConfig {
    const c = structuredClone(this.ready());
    if (c.runtime.token) c.runtime.token = REDACTED;
    c.server.tokens = c.server.tokens.map(() => REDACTED);
    // Credentials embedded in any URL value (search.postgresUrl, endpoints, source URLs).
    const scrub = (v: unknown): unknown => {
      if (typeof v === 'string') return /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? redactUrl(v) : v;
      if (Array.isArray(v)) return v.map(scrub);
      if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) (v as Record<string, unknown>)[k] = scrub(x);
      }
      return v;
    };
    return scrub(c) as BashirWebConfig;
  }

  /**
   * Optional local model client (Ollama / OpenAI-compatible server you run yourself).
   * Throws ConfigurationError unless `ai.enabled` is true. Nothing else in BashirWeb requires it.
   * The bearer token for OpenAI-compatible servers is read from BASHIRWEB_AI_API_KEY (never from config files).
   */
  get ai(): LocalModelClient {
    const config = this.ready();
    if (!this.aiClient) {
      const apiKey = process.env.BASHIRWEB_AI_API_KEY;
      this.aiClient = createLocalModel(config.ai, apiKey ? { apiKey } : {});
      if (!this.aiClient) throw new ConfigurationError('AI is disabled. Set ai.enabled, ai.provider and ai.model to use a local model (optional).');
    }
    return this.aiClient;
  }

  getVersion(): string {
    return VERSION;
  }

  async health(): Promise<HealthReport> {
    this.ready();
    if (this.remote) {
      const h = await this.remote.request<{ status: HealthReport['status']; checks: Record<string, unknown>; version: string }>('GET', 'health');
      return { status: h.status, runtime: 'remote', version: VERSION, checks: { ...h.checks, serverVersion: h.version } };
    }
    const h = await this.local.health();
    return { ...h, runtime: 'local', version: VERSION };
  }

  /** Searches the local index and/or configured sources. */
  async search(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
    this.ready();
    if (this.remote) {
      const { signal, ...rest } = options;
      return this.remote.request('POST', 'v1/search', { query, ...rest }, signal);
    }
    return this.local.search.search(query, options);
  }

  /** Returns query suggestions derived from recent search history. */
  async suggest(prefix: string, limit = 8): Promise<string[]> {
    this.ready();
    if (this.remote) return this.remote.request('GET', 'v1/search/suggest', { prefix, limit });
    return this.local.search.suggest(prefix, limit);
  }

  /** Returns recent search history (most recent first). */
  async searchHistory(limit = 20): Promise<Array<{ query: string; mode: string; resultCount: number; createdAt: string }>> {
    this.ready();
    if (this.remote) return this.remote.request('GET', 'v1/search/history', { limit });
    return this.local.search.searchHistory(limit);
  }

  /**
   * Fetches a URL and extracts its content (title, text, Markdown, metadata, tables, links, JSON-LD...).
   * Plain HTTP by default (network policy and robots.txt apply); `render: true` loads it in the browser first.
   */
  async extract(url: string, options: { render?: boolean; signal?: AbortSignal } = {}): Promise<ExtractedDocument> {
    this.ready();
    if (this.remote) {
      const { fetch: _meta, ...doc } = await this.remote.request<ExtractedDocument & { fetch?: unknown }>(
        'POST',
        'v1/extract',
        { url, format: 'json', ...(options.render ? { render: true } : {}) },
        options.signal,
      );
      return doc;
    }
    if (options.render) {
      const page = await this.local.openPage(url);
      try {
        return await page.extract({ format: 'json' });
      } finally {
        await page.close();
      }
    }
    return (await this.local.search.fetchDocument(url, options.signal ? { signal: options.signal } : {})).document;
  }

  /** Crawls and indexes pages, resolving with the crawl report. */
  async crawl(options: CrawlOptions & { index?: boolean }): Promise<CrawlReport> {
    this.ready();
    if (this.remote) {
      const { signal, onPage, respectRobots: _r, ...rest } = options;
      if (onPage) throw new ConfigurationError('onPage callbacks are not supported with the remote runtime');
      const job = await this.remote.request<{ id: string }>('POST', 'v1/crawl', rest, signal);
      return this.remote.waitForJob<CrawlReport>(job.id, signal);
    }
    return this.local.search.crawl(options).done;
  }

  /**
   * Starts a crawl and returns the running {@link CrawlJob} immediately, so you can
   * `pause()`/`resume()` it at a page boundary or `cancel()` it early. Await `job.done`
   * for the final report. Local runtime only (the remote runtime streams progress over WebSocket).
   */
  startCrawl(options: CrawlOptions & { index?: boolean }): CrawlJob {
    this.ready();
    if (this.remote) throw new ConfigurationError('startCrawl is not available with the remote runtime; use crawl() or the WebSocket progress stream');
    return this.local.search.crawler.start(options);
  }

  /** Opens a page (optionally navigating to `url`). Close it with `page.close()`. */
  async open(url?: string, options: { session?: string } = {}): Promise<WebPage> {
    this.ready();
    if (this.remote) {
      const client = this.remote;
      let session: RemoteSession;
      let owned = false;
      if (options.session) session = new RemoteSession(client, options.session, {});
      else {
        const info = await client.request<{ id: string }>('POST', 'v1/sessions', {});
        session = new RemoteSession(client, info.id, info);
        owned = true;
      }
      const created = await client.request<{ pageId: string }>('POST', `v1/sessions/${encodeURIComponent(session.id)}/pages`, url ? { url } : {});
      const page: RemotePage = new RemotePage(client, session.id, created.pageId, async () => {
        this.openRemotePages.delete(page);
        if (owned) await session.destroy().catch(() => undefined);
      });
      this.openRemotePages.add(page);
      return page;
    }
    return this.local.openPage(url, options);
  }

  /** Opens a full-featured local page (all BashirPage APIs). Local runtime only. */
  openPage(url?: string, options: { session?: string | BrowserSession } = {}): Promise<BashirPage> {
    return this.local.openPage(url, options);
  }

  /**
   * Logs into a site using credentials you authorise, in a session. Local runtime only.
   *
   * Opens a page (in the given session or a fresh context), fills the login form with the
   * supplied credentials, submits it, and waits for the login to complete. If a CAPTCHA
   * challenge is detected, it is handed to `options.onCaptcha` — you solve it in the browser
   * — and the login continues. BashirWeb never solves CAPTCHAs automatically.
   *
   * The authenticated session (cookies and storage) is retained on the returned page, so you
   * can continue using it as the logged-in user.
   *
   * @returns the login result and the authenticated page for further use.
   */
  async login(options: LoginOptions & { session?: string | BrowserSession }): Promise<{ result: LoginResult; page: BashirPage }> {
    const { session, ...loginOptions } = options;
    const page = await this.openPage(undefined, session ? { session } : {});
    const result = await loginTo(page, loginOptions);
    return { result, page };
  }

  /** Browser management (local runtime only). */
  get browser(): {
    launch(config?: LaunchConfig): Promise<BashirBrowser>;
    launchPersistent: BrowserManager['launchPersistent'];
    connect(endpoint: string): Promise<BashirBrowser>;
    list(): BashirBrowser[];
    devices(): DeviceDescriptor[];
    device(name: string): DeviceDescriptor;
    newApiRequest: BrowserManager['newApiRequest'];
    closeAll(): Promise<void>;
  } {
    const m = this.local.browsers;
    return {
      launch: (c) => m.launch(c),
      launchPersistent: (dir, c) => m.launchPersistent(dir, c),
      connect: (e) => m.connect(e),
      list: () => m.list(),
      devices: () => m.devices(),
      device: (n) => m.device(n),
      newApiRequest: (o) => m.newApiRequest(o),
      closeAll: () => m.closeAll(),
    };
  }

  /**
   * Files BashirWeb wrote under the data directory (downloads, screenshots, traces, HAR, videos, PDFs,
   * coverage, storage states): list, stats, delete and prune by `artifacts.*` retention and quotas.
   * Local runtime only.
   */
  get artifacts(): ArtifactManager {
    const a = this.local.services.artifacts;
    if (!a) throw new ConfigurationError('Artifact management is not available');
    return a;
  }

  /** Connects to an existing browser over CDP/WebSocket. Local runtime only. */
  connect(endpoint: string): Promise<BashirBrowser> {
    return this.local.browsers.connect(endpoint);
  }

  /** Session management. */
  get sessions() {
    const self = this;
    return {
      async create(options: CreateSessionOptions = {}): Promise<BrowserSession | RemoteSession> {
        self.ready();
        if (self.remote) {
          const info = await self.remote.request<{ id: string }>('POST', 'v1/sessions', {
            ...(options.name ? { name: options.name } : {}),
            ...(options.ttl ? { ttl: options.ttl } : {}),
            ...(options.idleTimeout ? { idleTimeout: options.idleTimeout } : {}),
          });
          return new RemoteSession(self.remote, info.id, info);
        }
        return self.local.sessions.create(options);
      },
      async list(): Promise<unknown[]> {
        self.ready();
        if (self.remote) return (await self.remote.request<{ sessions: unknown[] }>('GET', 'v1/sessions')).sessions;
        return self.local.sessions.list();
      },
      async destroy(id: string): Promise<void> {
        self.ready();
        if (self.remote) await self.remote.request('DELETE', `v1/sessions/${encodeURIComponent(id)}`);
        else await self.local.sessions.destroy(id);
      },
      /** Persists storage state (cookies, localStorage). Local runtime only. */
      save: (id: string) => self.local.sessions.save(id),
      /** Restores a saved session. Local runtime only. */
      restore: (id: string, options?: Omit<CreateSessionOptions, 'restoreFrom'>) => self.local.sessions.restore(id, options),
      listSaved: () => self.local.sessions.listSaved(),
    };
  }

  /** Workflow management and execution. */
  get workflows() {
    const self = this;
    return {
      validate: (definition: unknown): ValidationResult => validateWorkflow(definition),
      async run(workflow: string | WorkflowDefinition, options: RunOptions & { session?: string } = {}): Promise<Omit<WorkflowRunRecord, 'definition'>> {
        self.ready();
        if (self.remote) {
          const { signal, session, inputs } = options;
          const job = await self.remote.request<{ id: string }>(
            'POST',
            'v1/workflows/run',
            { ...(typeof workflow === 'string' ? { id: workflow } : { definition: workflow }), ...(inputs ? { inputs } : {}), ...(session ? { session } : {}) },
            signal,
          );
          return self.remote.waitForJob(job.id, signal);
        }
        const { run } = await self.local.startWorkflow(workflow, options);
        return run.done;
      },
      /** Starts a run and returns a handle with `cancel()` and `done`. Local runtime only. */
      start: async (workflow: string | WorkflowDefinition, options: RunOptions & { session?: string } = {}) =>
        (await self.local.startWorkflow(workflow, options)).run,
      resume: (runId: string, options: RunOptions & { session?: string; fromStart?: boolean } = {}) => self.local.resumeWorkflow(runId, options),
      save: (definition: WorkflowDefinition) => self.local.workflows.save(definition),
      get: (id: string, version?: number) => self.local.workflows.get(id, version),
      list: () => self.local.workflows.list(),
      versions: (id: string) => self.local.workflows.versions(id),
      delete: (id: string) => self.local.workflows.delete(id),
      export: (id: string, version?: number) => self.local.workflows.export(id, version),
      import: (json: string | object) => self.local.workflows.import(json),
      history: (options?: { workflowId?: string; limit?: number }) => self.local.workflows.history(options),
      getRun: (runId: string) => self.local.workflows.getRun(runId),
      cancel: (runId: string) => self.local.workflows.cancel(runId),
    };
  }

  /** Local search index management (local runtime only). */
  get index() {
    const svc = () => this.local.search;
    return {
      addUrl: (url: string, options?: { respectRobots?: boolean }) => svc().indexUrl(url, options),
      addHtml: (html: string, url: string) => svc().indexHtml(html, url),
      query: (query: string, options?: Parameters<ReturnType<typeof svc>['index']['query']>[1]): Promise<IndexQueryResult> => svc().index.query(query, options),
      remove: (url: string) => svc().index.remove(url),
      stats: () => svc().stats(),
      crawlHistory: (limit?: number) => svc().history(limit),
      clearCache: () => svc().clearCache(),
    };
  }

  /** Agent tools with structured results (local: executed in-process; remote: executed by the server). */
  get agent() {
    const self = this;
    return {
      async listTools(): Promise<ToolInfo[]> {
        self.ready();
        if (self.remote) return (await self.remote.request<{ tools: ToolInfo[] }>('GET', 'v1/tools')).tools;
        return self.tools().list();
      },
      async call(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<AgentResult> {
        self.ready();
        if (self.remote) return self.remote.request('POST', `v1/tools/${encodeURIComponent(name)}`, args, signal);
        return self.tools().call(name, args, signal ? { signal } : {});
      },
    };
  }

  /** The local agent tool registry. Local runtime only. */
  tools(): ToolRegistry {
    this.toolRegistry ??= createAgentTools(this.local);
    return this.toolRegistry;
  }

  /**
   * The agent engine (Phase 10): plans goals into tool-call sequences, executes them
   * with persisted task state, supports resume after interruption, and records an
   * audit log. Tasks are persisted under `dataDir/agent` so they survive restarts.
   * Local runtime only.
   */
  agentEngine(): AgentEngine {
    this.ready();
    this.agentEngineInstance ??= new AgentEngine(this.tools(), new TaskStore(this.local.paths.agent));
    return this.agentEngineInstance;
  }

  /** An MCP server exposing the agent tools, resources and prompts (serve over stdio with `.serve()`). Local runtime only. */
  mcp(): McpServer {
    const config = this.ready();
    const resources = this.mcpResources();
    const prompts = this.mcpPrompts();
    return new McpServer(this.tools(), {
      name: 'bashirweb',
      version: VERSION,
      instructions: 'BashirWeb browser automation and web search tools. Describe elements by their visible label or role.',
      resources,
      prompts,
      authToken: config.mcp.authToken,
    });
  }

  /** Built-in MCP resources: runtime status and search-index statistics. */
  private mcpResources(): ResourceRegistry {
    const registry = new ResourceRegistry();
    registry.register({ uri: 'bashirweb://version', name: 'version', description: 'BashirWeb version and runtime mode.', mimeType: 'text/markdown' }, () => ({
      uri: 'bashirweb://version',
      mimeType: 'text/markdown',
      text: `# BashirWeb\n\n- **Version:** ${VERSION}\n- **Runtime:** ${this.localRuntime ? 'local' : 'remote'}\n`,
    }));
    registry.register(
      { uri: 'bashirweb://health', name: 'health', description: 'Current health status and runtime checks.', mimeType: 'text/markdown' },
      async () => {
        const h = await this.health();
        const lines = Object.entries(h.checks).map(([k, v]) => `- **${k}:** ${JSON.stringify(v)}`);
        return {
          uri: 'bashirweb://health',
          mimeType: 'text/markdown',
          text: `# Health\n\n**Status:** ${h.status} (${h.runtime})\n\n${lines.join('\n')}`,
        };
      },
    );
    registry.register(
      { uri: 'bashirweb://index/stats', name: 'index-stats', description: 'Search index statistics.', mimeType: 'application/json' },
      async () => ({ uri: 'bashirweb://index/stats', mimeType: 'application/json', text: JSON.stringify(await this.local.search.stats(), null, 2) }),
    );
    return registry;
  }

  /** Built-in MCP prompts: reusable task templates for the agent. */
  private mcpPrompts(): PromptRegistry {
    const registry = new PromptRegistry();
    registry.register(
      {
        name: 'summarize',
        description: 'Summarise a web page or search result set.',
        arguments: [{ name: 'topic', description: 'What to summarise.', required: true }],
      },
      (args) => [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: `Use the available web_search and web_extract tools to gather information about "${args.topic}". Then produce a concise, factual summary with sources.`,
          },
        },
      ],
    );
    registry.register(
      {
        name: 'compare',
        description: 'Compare two topics using search results.',
        arguments: [
          { name: 'a', description: 'First topic.', required: true },
          { name: 'b', description: 'Second topic.', required: true },
        ],
      },
      (args) => [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: `Compare "${args.a}" and "${args.b}". Use web_search to find information on both, then produce a structured comparison highlighting key differences and similarities.`,
          },
        },
      ],
    );
    return registry;
  }

  /** Closes browsers, sessions and databases. */
  async shutdown(): Promise<void> {
    for (const p of [...this.openRemotePages]) await p.close().catch(() => undefined);
    await this.localRuntime?.close();
    this.localRuntime = null;
    this.remote = null;
    this.config = null;
    this.toolRegistry = null;
    this.initializing = null;
  }
}

/** Creates and initializes a BashirWeb instance. */
export async function createBashirWeb(options: BashirWebOptions = {}): Promise<BashirWeb> {
  return new BashirWeb(options).initialize();
}
