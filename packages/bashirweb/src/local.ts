import { EventBus, Logger, jsonStderrSink, prettyStderrSink, type BashirWebConfig } from '@dream_engine/core';
import {
  ArtifactManager,
  BrowserManager,
  LocatorMemory,
  RecoveryEngine,
  SessionManager,
  type BashirPage,
  type BrowserServices,
  type BrowserSession,
} from '@dream_engine/browser';
import { SearchService, type PageRenderer } from '@dream_engine/search';
import {
  ApprovalManager,
  SecurityPolicyEngine,
  DEFAULT_LOCALIZATIONS,
  networkPolicyFromConfig,
  type ApprovalHandler,
  type ConsequentialCategory,
  type NetworkPolicy,
} from '@dream_engine/security';
import { ensureDataDir, type DataDirLayout } from '@dream_engine/storage';
import { WorkflowEngine, type RunOptions, type WorkflowDefinition, type WorkflowRun, type ResumeOptions } from '@dream_engine/workflow';
import { BrowserWorkflowHost } from './workflow-host.js';

export interface LocalRuntimeOptions {
  config: BashirWebConfig;
  events?: EventBus;
  logger?: Logger;
  approvalHandler?: ApprovalHandler;
  /** Use the hosted-mode network policy (server.allowPrivateNetwork). */
  hosted?: boolean;
}

/**
 * The local runtime: owns the browser manager, sessions, search service and workflow engine.
 * Components are created lazily so that, e.g., a search-only program never launches a browser.
 */
export class LocalRuntime {
  readonly config: BashirWebConfig;
  readonly events: EventBus;
  readonly logger: Logger;
  readonly approvals: ApprovalManager;
  readonly policy: NetworkPolicy;
  readonly policyEngine: SecurityPolicyEngine;
  readonly services: BrowserServices;
  readonly browsers: BrowserManager;
  readonly sessions: SessionManager;
  readonly paths: DataDirLayout;
  private searchService: SearchService | null = null;
  private workflowEngine: WorkflowEngine | null = null;
  private closed = false;

  constructor(options: LocalRuntimeOptions) {
    this.config = options.config;
    this.events = options.events ?? new EventBus();
    this.logger =
      options.logger ??
      new Logger('bashirweb', { level: this.config.logging.level, sink: this.config.logging.format === 'json' ? jsonStderrSink : prettyStderrSink });
    this.approvals = new ApprovalManager(this.config.security.approval.mode, options.approvalHandler);
    this.policy = networkPolicyFromConfig(this.config, { hosted: options.hosted ?? false });
    this.policyEngine = new SecurityPolicyEngine({
      sites: this.config.security.approval.sites.map((site) => ({
        match: site.match,
        categories: site.categories as ConsequentialCategory[] | undefined,
        patterns: site.patterns?.map((p) => ({ category: p.category as ConsequentialCategory, patterns: p.patterns.map((pat) => new RegExp(pat, 'i')) })),
        note: site.note,
      })),
      localizations: this.config.security.approval.localizations
        ? DEFAULT_LOCALIZATIONS.filter((l) => this.config.security.approval.localizations!.includes(l.locale))
        : DEFAULT_LOCALIZATIONS,
    });
    this.paths = ensureDataDir(this.config.runtime.dataDir);
    this.services = {
      config: this.config,
      events: this.events,
      logger: this.logger,
      approvals: this.approvals,
      policyEngine: this.policyEngine,
      recovery: new RecoveryEngine(this.config.recovery),
      memory: new LocatorMemory(),
      policy: this.policy,
      downloadsDir: this.paths.downloads,
      screenshotsDir: this.paths.screenshots,
      artifacts: new ArtifactManager(this.config, this.events, Date.now, options.hosted ?? false),
      hosted: options.hosted ?? false,
    };
    // Apply retention once at startup (no-op unless artifacts.* limits are configured).
    const { maxAgeHours, maxTotalBytes, maxFiles } = this.config.artifacts;
    if (maxAgeHours || maxTotalBytes || maxFiles)
      void this.services.artifacts?.prune().catch((error: unknown) => this.logger.warn('artifact pruning failed', { error: (error as Error)?.message }));
    this.browsers = new BrowserManager(this.services);
    this.sessions = new SessionManager(this.browsers, this.paths.sessions);
    // Rehydrate persisted session records so they survive a restart (R9).
    this.sessions.load();
    this.sessions.startCleanup();
  }

  /** Renders a page in the shared browser (used by `crawl({ render: true })`). */
  readonly renderer: PageRenderer = async (url) => {
    const browser = await this.browsers.shared();
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      const nav = await page.goto(url, { waitUntil: 'load' });
      return { html: await page.content(), url: page.url(), status: nav.status };
    } finally {
      await ctx.close();
    }
  };

  get search(): SearchService {
    if (!this.searchService) {
      this.searchService = new SearchService({
        config: this.config,
        policy: this.policy,
        events: this.events,
        logger: this.logger.child('search'),
        directory: this.paths.search,
        renderer: this.renderer,
      });
    }
    return this.searchService;
  }

  get workflows(): WorkflowEngine {
    if (!this.workflowEngine) {
      this.workflowEngine = new WorkflowEngine({
        directory: this.paths.workflows,
        events: this.events,
        approvals: this.approvals,
        logger: this.logger.child('workflow'),
      });
    }
    return this.workflowEngine;
  }

  /** Opens a page in a fresh, isolated context of the shared browser (or in a session). */
  async openPage(url?: string, options: { session?: string | BrowserSession } = {}): Promise<BashirPage> {
    let page: BashirPage;
    if (options.session) {
      const session = typeof options.session === 'string' ? this.sessions.get(options.session) : options.session;
      page = await session.newPage();
    } else {
      const browser = await this.browsers.shared();
      const ctx = await browser.newContext();
      page = await ctx.newPage();
      // Closing the last page of an ad-hoc context closes the context.
      const close = page.close.bind(page);
      page.close = async () => {
        await close();
        if (ctx.pages().every((p) => p.isClosed)) await ctx.close();
      };
    }
    if (url) await page.goto(url);
    return page;
  }

  /** Runs a workflow in a session (created on demand and destroyed afterwards when not provided). */
  async startWorkflow(
    workflow: string | WorkflowDefinition,
    options: RunOptions & { session?: string | BrowserSession; owner?: string } = {},
  ): Promise<{ run: WorkflowRun; host: BrowserWorkflowHost }> {
    const { session: given, owner, ...runOptions } = options;
    const session = given
      ? typeof given === 'string'
        ? this.sessions.get(given, owner)
        : given
      : await this.sessions.create({ name: 'workflow', ...(owner ? { owner } : {}) });
    const host = new BrowserWorkflowHost(session.context, { screenshotsDir: this.paths.screenshots });
    const run = this.workflows.start(workflow, host, runOptions);
    if (!given) void run.done.finally(() => this.sessions.destroy(session.id).catch(() => undefined));
    return { run, host };
  }

  async resumeWorkflow(runId: string, options: ResumeOptions & { session?: string | BrowserSession; owner?: string } = {}): Promise<WorkflowRun> {
    const { session: given, owner, ...resumeOptions } = options;
    const session = given
      ? typeof given === 'string'
        ? this.sessions.get(given, owner)
        : given
      : await this.sessions.create({ name: 'workflow-resume', ...(owner ? { owner } : {}) });
    const host = new BrowserWorkflowHost(session.context, { screenshotsDir: this.paths.screenshots });
    const run = this.workflows.resume(runId, host, resumeOptions);
    if (!given) void run.done.finally(() => this.sessions.destroy(session.id).catch(() => undefined));
    return run;
  }

  async health(): Promise<{ status: 'ok' | 'degraded' | 'error'; checks: Record<string, unknown> }> {
    const checks: Record<string, unknown> = {};
    let status: 'ok' | 'degraded' | 'error' = 'ok';
    const engines = this.browsers.detectEngines();
    checks['engines'] = engines;
    // Sessions launch the configured engine, so "some other engine is installed" is not healthy.
    const engine = this.config.browser.engine;
    checks['engine'] = engine;
    if ((engines.find((e) => e.engine === engine)?.source ?? 'missing') === 'missing') status = 'degraded';
    checks['browsers'] = this.browsers.health();
    checks['sessions'] = { active: this.sessions.count() };
    // The search service opens the index lazily; if that fails (for example no FTS5 in node:sqlite),
    // health must still answer, reporting the problem instead of failing the request.
    try {
      checks['index'] = await this.search.stats();
      checks['sources'] = this.search.listSources();
    } catch (error) {
      checks['index'] = { error: (error as Error).message };
      status = 'degraded';
    }
    checks['dataDir'] = this.config.runtime.dataDir;
    return { status, checks };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.sessions.stopCleanup();
    const errors: unknown[] = [];
    for (const p of [this.searchService?.close(), this.sessions.closeAll(), this.browsers.closeAll()]) {
      try {
        await p;
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) this.logger.warn('errors during shutdown', { errors: errors.map((e) => (e as Error).message) });
  }
}
