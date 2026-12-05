import { createHash } from 'node:crypto';
import {
  CancelledError,
  CrawlError,
  createId,
  getDomain,
  isSameSite,
  normalizeUrl,
  redactUrl,
  retry,
  sleep,
  type EventBus,
  type Logger,
} from '@dream_engine/core';
import { extractDocument, extractLinks, parseHtml, type ExtractedDocument } from '@dream_engine/extraction';
import type { Database } from '@dream_engine/storage';
import type { FetchResult, SafeFetcher } from './fetcher.js';
import type { RobotsCache } from './robots.js';
import { discoverSitemapUrls } from './sitemap.js';

/** Optional renderer for JavaScript-heavy pages (BashirWeb wires a real browser here). */
export type PageRenderer = (url: string, signal?: AbortSignal) => Promise<{ html: string; url: string; status: number | null }>;

export interface CrawlOptions {
  seeds: string[];
  maxDepth?: number;
  maxPages?: number;
  concurrency?: number;
  /** Minimum delay between requests to the same host (ms). Robots crawl-delay is honoured if larger. */
  perDomainDelay?: number;
  /** Respect robots.txt (default true). */
  respectRobots?: boolean;
  /** Restrict to the seed sites (default true). */
  sameSite?: boolean;
  /** Seed the queue from sitemaps declared in robots.txt and /sitemap.xml (default true). */
  useSitemaps?: boolean;
  /** Only crawl URLs matching at least one pattern (substring or RegExp). */
  include?: Array<string | RegExp>;
  /** Skip URLs matching any pattern. */
  exclude?: Array<string | RegExp>;
  /** Follow rel="nofollow" links (default false). */
  followNofollow?: boolean;
  retries?: number;
  timeout?: number;
  /** Render pages in a browser instead of plain HTTP fetching. */
  render?: boolean;
  signal?: AbortSignal;
  /** Called for every successfully processed HTML page. */
  onPage?: (page: CrawledPage) => void | Promise<void>;
  /** Skip re-indexing pages whose content is unchanged (change detection via content hash). */
  incremental?: boolean;
}

export interface CrawledPage {
  url: string;
  requestedUrl: string;
  depth: number;
  status: number | null;
  contentType: string;
  document: ExtractedDocument;
  /** True when meta robots / X-Robots-Tag says noindex. */
  noindex: boolean;
  fetchedAt: string;
  durationMs: number;
  rendered: boolean;
}

export interface CrawlPageRecord {
  url: string;
  depth: number;
  status: number | null;
  outcome: 'fetched' | 'skipped' | 'failed' | 'blocked' | 'unchanged';
  reason: string | null;
  title: string | null;
  durationMs: number | null;
  links: number;
}

export interface CrawlReport {
  id: string;
  seeds: string[];
  status: 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  visited: number;
  fetched: number;
  failed: number;
  skipped: number;
  blocked: number;
  unchanged: number;
  queued: number;
  pages: CrawlPageRecord[];
  robots: Array<{ origin: string; status: string }>;
  error: string | null;
}

function matches(patterns: Array<string | RegExp>, url: string): boolean {
  return patterns.some((p) => (p instanceof RegExp ? p.test(url) : url.includes(p)));
}

const NON_HTML_EXT =
  /\.(jpg|jpeg|png|gif|webp|svg|ico|pdf|zip|gz|tgz|rar|7z|exe|dmg|msi|mp3|mp4|avi|mov|webm|woff2?|ttf|eot|css|js|json|xml|rss|atom|csv|xlsx?|docx?|pptx?)(\?|$)/i;

/** A running crawl. Await `done` for the final report; call `cancel()` to stop early, `pause()`/`resume()` to suspend and restart. */
export class CrawlJob {
  readonly id = createId('crawl');
  readonly report: CrawlReport;
  readonly done: Promise<CrawlReport>;
  private readonly controller = new AbortController();
  private paused = false;
  private readonly resumeWaiters: Array<() => void> = [];

  constructor(
    private readonly crawler: Crawler,
    private readonly options: CrawlOptions,
  ) {
    this.report = {
      id: this.id,
      seeds: options.seeds.map(redactUrl),
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: 0,
      visited: 0,
      fetched: 0,
      failed: 0,
      skipped: 0,
      blocked: 0,
      unchanged: 0,
      queued: 0,
      pages: [],
      robots: [],
      error: null,
    };
    if (options.signal) {
      if (options.signal.aborted) this.controller.abort();
      else options.signal.addEventListener('abort', () => this.controller.abort(), { once: true });
    }
    this.done = this.crawler.run(this, options, this.controller.signal);
  }

  cancel(): void {
    this.controller.abort();
  }

  /** Suspends the crawl at the next page boundary. In-flight pages finish; no new pages start until `resume()`. */
  async pause(): Promise<void> {
    if (this.paused || this.report.status !== 'running') return;
    this.paused = true;
    this.report.status = 'paused';
    this.crawler.persist(this.report);
  }

  /** Resumes a paused crawl. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.report.status = 'running';
    const waiters = this.resumeWaiters.splice(0);
    for (const w of waiters) w();
  }

  get isPaused(): boolean {
    return this.paused;
  }

  async waitIfPaused(): Promise<void> {
    if (this.paused) {
      await new Promise<void>((resolve) => this.resumeWaiters.push(resolve));
    }
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  progress(): { visited: number; queued: number; failed: number; fetched: number; status: CrawlReport['status'] } {
    return { visited: this.report.visited, queued: this.report.queued, failed: this.report.failed, fetched: this.report.fetched, status: this.report.status };
  }
}

/**
 * Polite, policy-aware crawler: robots.txt, sitemaps, per-domain rate limiting, depth/page limits,
 * URL normalisation and dedupe, retries for transient failures, cancellation and persisted history.
 */
export class Crawler {
  private readonly lastRequestAt = new Map<string, number>();
  private readonly hostLocks = new Map<string, Promise<void>>();
  readonly jobs = new Map<string, CrawlJob>();

  constructor(
    private readonly deps: {
      fetcher: SafeFetcher;
      robots: RobotsCache;
      events: EventBus;
      logger: Logger;
      defaults: {
        maxDepth: number;
        maxPages: number;
        concurrency: number;
        perDomainDelay: number;
        respectRobots: boolean;
        sameSite: boolean;
        useSitemaps: boolean;
        retries: number;
        timeout: number;
        maxBytes: number;
      };
      renderer?: PageRenderer;
      db?: Database;
    },
  ) {
    deps.db?.exec(`
      CREATE TABLE IF NOT EXISTS crawl_history (
        id TEXT PRIMARY KEY, seeds TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
        visited INTEGER NOT NULL DEFAULT 0, fetched INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
        skipped INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, report TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS crawl_fingerprints (
        url TEXT PRIMARY KEY, content_hash TEXT NOT NULL, fetched_at TEXT NOT NULL
      );
    `);
  }

  /** Starts a crawl and returns the job immediately. */
  start(options: CrawlOptions): CrawlJob {
    if (!options.seeds?.length) throw new CrawlError('At least one seed URL is required');
    for (const s of options.seeds) {
      if (!/^https?:\/\//i.test(s)) throw new CrawlError(`Seed must be an http(s) URL: ${s}`);
    }
    const job = new CrawlJob(this, options);
    this.jobs.set(job.id, job);
    void job.done.finally(() => {
      // Keep the 50 most recent jobs in memory.
      if (this.jobs.size > 50) this.jobs.delete(this.jobs.keys().next().value!);
    });
    return job;
  }

  /** Crawls and waits for the report. */
  async crawl(options: CrawlOptions): Promise<CrawlReport> {
    return this.start(options).done;
  }

  /** Crawl history from SQLite (most recent first). */
  history(limit = 20): Array<Omit<CrawlReport, 'pages'> & { pageCount: number }> {
    if (!this.deps.db) return [...this.jobs.values()].map((j) => ({ ...j.report, pageCount: j.report.pages.length }));
    const rows = this.deps.db.prepare('SELECT report FROM crawl_history ORDER BY started_at DESC LIMIT ?').all(limit) as Array<{ report: string }>;
    return rows.map((r) => {
      const rep = JSON.parse(r.report) as CrawlReport;
      const { pages, ...rest } = rep;
      return { ...rest, pageCount: pages.length };
    });
  }

  getReport(id: string): CrawlReport | null {
    const job = this.jobs.get(id);
    if (job) return job.report;
    const row = this.deps.db?.prepare('SELECT report FROM crawl_history WHERE id = ?').get(id) as { report: string } | undefined;
    return row ? (JSON.parse(row.report) as CrawlReport) : null;
  }

  persist(report: CrawlReport): void {
    this.deps.db
      ?.prepare(
        'INSERT INTO crawl_history (id, seeds, status, started_at, finished_at, visited, fetched, failed, skipped, blocked, report) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, finished_at=excluded.finished_at, visited=excluded.visited, fetched=excluded.fetched, failed=excluded.failed, skipped=excluded.skipped, blocked=excluded.blocked, report=excluded.report',
      )
      .run(
        report.id,
        JSON.stringify(report.seeds),
        report.status,
        report.startedAt,
        report.finishedAt,
        report.visited,
        report.fetched,
        report.failed,
        report.skipped,
        report.blocked,
        JSON.stringify(report),
      );
  }

  /** Waits until the host may be requested again (per-domain rate limiting, serialized per host). */
  /** Stable content fingerprint for change detection. */
  private fingerprint(html: string): string {
    return createHash('sha256').update(html).digest('hex');
  }

  /** Returns the stored fingerprint hash for a URL, or null. */
  private getFingerprint(url: string): string | null {
    const row = this.deps.db?.prepare('SELECT content_hash FROM crawl_fingerprints WHERE url = ?').get(url) as { content_hash: string } | undefined;
    return row?.content_hash ?? null;
  }

  /** Records the fingerprint for a URL (change detection). */
  private setFingerprint(url: string, hash: string): void {
    this.deps.db
      ?.prepare(
        'INSERT INTO crawl_fingerprints (url, content_hash, fetched_at) VALUES (?,?,?) ON CONFLICT(url) DO UPDATE SET content_hash=excluded.content_hash, fetched_at=excluded.fetched_at',
      )
      .run(url, hash, new Date().toISOString());
  }

  /** Drops fingerprints (e.g. for a full re-crawl). */
  clearFingerprints(): void {
    this.deps.db?.exec('DELETE FROM crawl_fingerprints');
  }

  private async throttle(host: string, delay: number, signal: AbortSignal): Promise<void> {
    const prev = this.hostLocks.get(host) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    this.hostLocks.set(
      host,
      prev.then(() => next),
    );
    await prev;
    try {
      const wait = (this.lastRequestAt.get(host) ?? 0) + delay - Date.now();
      if (wait > 0) await sleep(wait, signal);
      this.lastRequestAt.set(host, Date.now());
    } finally {
      release();
    }
  }

  /** @internal */
  async run(job: CrawlJob, options: CrawlOptions, signal: AbortSignal): Promise<CrawlReport> {
    const d = this.deps.defaults;
    const maxDepth = options.maxDepth ?? d.maxDepth;
    const maxPages = options.maxPages ?? d.maxPages;
    const concurrency = Math.max(1, options.concurrency ?? d.concurrency);
    const perDomainDelay = options.perDomainDelay ?? d.perDomainDelay;
    const respectRobots = options.respectRobots ?? d.respectRobots;
    const sameSite = options.sameSite ?? d.sameSite;
    const useSitemaps = options.useSitemaps ?? d.useSitemaps;
    const retries = options.retries ?? d.retries;
    const report = job.report;
    const started = Date.now();
    const seen = new Set<string>();
    const queue: Array<{ url: string; depth: number }> = [];
    const seeds = options.seeds.map((s) => normalizeUrl(s));
    const enqueue = (url: string, depth: number) => {
      let n: string;
      try {
        n = normalizeUrl(url);
      } catch {
        return;
      }
      if (seen.has(n) || depth > maxDepth) return;
      if (!/^https?:/i.test(n) || NON_HTML_EXT.test(new URL(n).pathname)) return;
      if (sameSite && !seeds.some((s) => isSameSite(s, n, false))) return;
      if (options.include?.length && depth > 0 && !matches(options.include, n)) return;
      if (options.exclude?.length && matches(options.exclude, n)) return;
      seen.add(n);
      queue.push({ url: n, depth });
    };
    this.deps.events.emit('crawler:started', { crawlId: job.id, seeds: report.seeds });
    this.persist(report);
    try {
      for (const s of seeds) enqueue(s, 0);
      if (useSitemaps) {
        for (const s of seeds) {
          let status: Awaited<ReturnType<RobotsCache['get']>> | null = null;
          try {
            status = respectRobots ? await this.deps.robots.get(s) : null;
          } catch (error) {
            // Seed blocked by the network policy: it is recorded as "blocked" when visited.
            if ((error as Error).name === 'SecurityError') continue;
            throw error;
          }
          const declared = status?.robots.sitemaps ?? [];
          const entries = await discoverSitemapUrls(this.deps.fetcher, declared.length ? declared : [`${new URL(s).origin}/sitemap.xml`], {
            maxUrls: maxPages * 2,
            signal,
          });
          for (const e of entries) enqueue(e.url, 1);
        }
      }
      let active = 0;
      let processed = 0;
      let settled = false;
      const done = new Promise<void>((resolve, reject) => {
        const finish = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        const fail = (err: unknown) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        };
        const pump = async () => {
          if (settled) return;
          if (signal.aborted) {
            if (active === 0) finish();
            return;
          }
          // Pause gate: suspend at a page boundary until resume() is called.
          await job.waitIfPaused();
          if (settled || signal.aborted) return;
          while (!settled && active < concurrency && queue.length && processed < maxPages) {
            const item = queue.shift()!;
            processed++;
            active++;
            report.queued = queue.length;
            this.processUrl(item, options, report, retries, perDomainDelay, respectRobots, signal, (links) => {
              if (item.depth < maxDepth) for (const l of links) enqueue(l, item.depth + 1);
            })
              .catch((error: unknown) => {
                if (!(error instanceof CancelledError)) this.deps.logger.debug('crawl page error', { error: (error as Error).message });
              })
              .finally(() => {
                active--;
                report.queued = queue.length;
                this.deps.events.emit('crawler:progress', { crawlId: job.id, visited: report.visited, queued: queue.length, failed: report.failed });
                if ((queue.length === 0 || processed >= maxPages || signal.aborted) && active === 0) finish();
                else void pump();
              });
          }
          if (active === 0 && (queue.length === 0 || processed >= maxPages)) finish();
        };
        void pump().catch(fail);
      });
      await done;
      report.status = signal.aborted ? 'cancelled' : 'completed';
    } catch (error) {
      report.status = signal.aborted ? 'cancelled' : 'failed';
      report.error = (error as Error).message;
    }
    report.finishedAt = new Date().toISOString();
    report.durationMs = Date.now() - started;
    report.queued = queue.length;
    report.robots = this.deps.robots.snapshot().map((r) => ({ origin: r.origin, status: r.status }));
    this.persist(report);
    this.deps.events.emit('crawler:completed', { crawlId: job.id, visited: report.visited, failed: report.failed, duration: report.durationMs });
    return report;
  }

  private async processUrl(
    item: { url: string; depth: number },
    options: CrawlOptions,
    report: CrawlReport,
    retries: number,
    perDomainDelay: number,
    respectRobots: boolean,
    signal: AbortSignal,
    onLinks: (links: string[]) => void,
  ): Promise<void> {
    const record: CrawlPageRecord = {
      url: redactUrl(item.url),
      depth: item.depth,
      status: null,
      outcome: 'fetched',
      reason: null,
      title: null,
      durationMs: null,
      links: 0,
    };
    report.pages.push(record);
    report.visited++;
    const host = getDomain(item.url);
    try {
      if (respectRobots) {
        const verdict = await this.deps.robots.isAllowed(item.url);
        if (!verdict.allowed) {
          record.outcome = 'skipped';
          record.reason = verdict.reason;
          report.skipped++;
          return;
        }
      }
      const robotsDelay = respectRobots ? ((await this.deps.robots.crawlDelayMs(item.url)) ?? 0) : 0;
      const started = Date.now();
      let html: string;
      let finalUrl: string;
      let status: number | null;
      let contentType = 'text/html';
      let headers: Record<string, string> = {};
      let rendered = false;
      if (options.render && this.deps.renderer) {
        await this.throttle(host, Math.max(perDomainDelay, robotsDelay), signal);
        const r = await this.deps.renderer(item.url, signal);
        html = r.html;
        finalUrl = r.url;
        status = r.status;
        rendered = true;
      } else {
        const res: FetchResult = await retry(
          async () => {
            await this.throttle(host, Math.max(perDomainDelay, robotsDelay), signal);
            const r = await this.deps.fetcher.fetch(item.url, {
              timeout: options.timeout ?? this.deps.defaults.timeout,
              maxBytes: this.deps.defaults.maxBytes,
              signal,
            });
            if (r.status === 429 || r.status >= 500) throw new CrawlError(`HTTP ${r.status}`, { retryable: true, details: { status: r.status } });
            return r;
          },
          { attempts: retries + 1, delay: 1000, signal },
        );
        html = res.body;
        finalUrl = res.url;
        status = res.status;
        contentType = res.contentType;
        headers = res.headers;
      }
      record.status = status;
      record.durationMs = Date.now() - started;
      if (status !== null && status >= 400) {
        record.outcome = 'failed';
        record.reason = `HTTP ${status}`;
        report.failed++;
        return;
      }
      if (!rendered && !/html|xml/i.test(contentType)) {
        record.outcome = 'skipped';
        record.reason = `unsupported content type ${contentType.split(';')[0]}`;
        report.skipped++;
        return;
      }
      // Change detection: compare the content hash against the stored fingerprint.
      const hash = this.fingerprint(html);
      const previous = this.getFingerprint(finalUrl);
      if (options.incremental && previous === hash) {
        record.outcome = 'unchanged';
        record.reason = 'content unchanged since last crawl';
        record.title = extractDocument(html, { url: finalUrl }).title || null;
        report.unchanged++;
        // Fingerprints are still refreshed so the next crawl has a recent baseline.
        this.setFingerprint(finalUrl, hash);
        return;
      }
      const document = extractDocument(html, { url: finalUrl });
      record.title = document.title || null;
      const robotsMeta = `${document.metadata.robots ?? ''} ${headers['x-robots-tag'] ?? ''}`.toLowerCase();
      const noindex = /noindex|none/.test(robotsMeta);
      const nofollow = /nofollow|none/.test(robotsMeta);
      let links: string[] = [];
      if (!nofollow) {
        // Discover links from the whole page (navigation included), not just the main content.
        const $ = parseHtml(html);
        links = extractLinks($, $.root(), finalUrl, 2000)
          .filter((l) => l.url.startsWith('http') && (options.followNofollow || !l.nofollow))
          .map((l) => l.url);
      }
      record.links = links.length;
      report.fetched++;
      this.setFingerprint(finalUrl, hash);
      if (finalUrl !== item.url) onLinks([finalUrl]);
      onLinks(links);
      await options.onPage?.({
        url: finalUrl,
        requestedUrl: item.url,
        depth: item.depth,
        status,
        contentType,
        document,
        noindex,
        fetchedAt: new Date().toISOString(),
        durationMs: record.durationMs,
        rendered,
      });
    } catch (error) {
      if (error instanceof CancelledError || (error as Error).name === 'AbortError' || signal.aborted) {
        record.outcome = 'skipped';
        record.reason = 'cancelled';
        report.skipped++;
        throw new CancelledError();
      }
      const name = (error as Error).name;
      record.outcome = name === 'SecurityError' ? 'blocked' : 'failed';
      record.reason = (error as Error).message;
      if (record.outcome === 'blocked') report.blocked++;
      else report.failed++;
    }
  }
}
