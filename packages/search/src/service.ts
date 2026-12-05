import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  ConfigurationError,
  SearchError,
  Semaphore,
  getDomain,
  normalizeText,
  redactUrl,
  silentLogger,
  truncate,
  type BashirWebConfig,
  type EventBus,
  type Logger,
} from '@dream_engine/core';
import { extractDocument, type ExtractedDocument } from '@dream_engine/extraction';
import type { NetworkPolicy } from '@dream_engine/security';
import { openDatabase, type Database } from '@dream_engine/storage';
import { Crawler, type CrawlJob, type CrawlOptions, type CrawlReport, type PageRenderer } from './crawler.js';
import { SafeFetcher } from './fetcher.js';
import { PostgresSearchIndex } from './postgres-index.js';
import { SqliteSearchIndex, type IndexDocumentInput, type IndexResult, type SearchIndexBackend } from './index-store.js';
import { RobotsCache } from './robots.js';
import { createSourceAdapter, resultKey, type SearchSourceAdapter, type SourceResult } from './sources.js';

export type SearchMode = 'local' | 'sources' | 'hybrid' | 'live';

/** Where a result came from. `cache` results keep their original label in `origin`. */
export type ResultSource = 'index' | 'source' | 'live' | 'cache';

export interface SearchResult {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  /**
   * Title and snippet with query terms wrapped in <mark>...</mark> for display.
   * Only set when highlighting terms are available; otherwise omitted.
   */
  highlights?: { title: string; snippet: string };
  /** How this result was obtained. */
  source: ResultSource;
  /** Original label for cached results. */
  origin: Exclude<ResultSource, 'cache'>;
  /** Contributing providers, e.g. ["local-index"], ["searxng:home"]. */
  providers: string[];
  /** 1-based position in this response. */
  rank: number;
  /**
   * Provider relevance score: local index score in (0,1], or the score reported by the external source.
   * `null` when no provider reported one. Scores from different providers are not comparable.
   */
  score: number | null;
  /** Publication date only when found in the page or reported by the source. Never invented. */
  publishedAt: string | null;
  /** When BashirWeb fetched the page (index or live), if it did. */
  fetchedAt: string | null;
  engines: string[];
}

export interface SearchOptions {
  mode?: SearchMode;
  limit?: number;
  page?: number;
  domains?: string[];
  excludeDomains?: string[];
  language?: string;
  timeRange?: 'day' | 'week' | 'month' | 'year';
  /** Restrict to these configured source names. */
  sources?: string[];
  /** Use the result cache (default true when cacheTtl > 0). */
  cache?: boolean;
  /** Live mode: how many top results to fetch and verify (default 3, max 10). */
  liveFetch?: number;
  /** Live mode: add successfully fetched pages to the local index (default false). */
  indexLive?: boolean;
  /** Max results per domain in the local index. */
  perDomainLimit?: number;
  signal?: AbortSignal;
}

export interface ProviderStatus {
  name: string;
  kind: 'index' | 'source' | 'live';
  status: 'ok' | 'error' | 'skipped';
  count: number;
  durationMs: number;
  error?: string;
}

export interface SearchResponse {
  query: string;
  mode: SearchMode;
  page: number;
  limit: number;
  /** Total matches when a single provider reported it; otherwise null. */
  total: number | null;
  results: SearchResult[];
  providers: ProviderStatus[];
  cached: boolean;
  /** For cached responses: when the response was originally produced. */
  generatedAt: string;
  durationMs: number;
  warnings: string[];
}

export interface SearchServiceOptions {
  config: BashirWebConfig;
  policy: NetworkPolicy;
  events: EventBus;
  logger?: Logger;
  /** Directory for the index and metadata databases (default `<dataDir>/search`). Use ":memory:" for ephemeral. */
  directory?: string;
  /** Custom index backend (defaults to SQLite FTS5). */
  index?: SearchIndexBackend;
  /** Browser renderer used for `crawl({ render: true })`. */
  renderer?: PageRenderer;
}

/** Reciprocal Rank Fusion constant. */
const RRF_K = 60;

/** Picks the passage of a document that best matches the query terms. */
export function bestPassage(doc: ExtractedDocument, query: string, max = 240): string {
  const terms = normalizeText(query)
    .split(' ')
    .filter((t) => t.length > 1);
  const candidates = doc.paragraphs.length ? doc.paragraphs : doc.text.split(/\n+/);
  let best = '';
  let bestScore = -1;
  for (const p of candidates) {
    const n = normalizeText(p);
    if (n.length < 20) continue;
    const score = terms.reduce((acc, t) => acc + (n.includes(t) ? 1 : 0), 0);
    if (score > bestScore) {
      best = p;
      bestScore = score;
    }
  }
  return truncate(best || doc.metadata.description || doc.text, max);
}

/**
 * Wraps occurrences of the query terms in `text` with <mark>...</mark> for
 * display highlighting. Terms are matched case-insensitively as whole words.
 * The input text is never mutated; HTML-escaping is applied first so the
 * output is safe to render. Returns the original text when no term matches.
 */
export function highlightText(text: string, terms: string[]): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (!terms.length) return escaped;
  let out = escaped;
  for (const raw of terms) {
    const term = raw.toLowerCase();
    if (!term) continue;
    const lower = out.toLowerCase();
    let result = '';
    let i = 0;
    while (i < lower.length) {
      const at = lower.indexOf(term, i);
      if (at === -1) {
        result += out.slice(i);
        break;
      }
      const before = out.slice(i, at);
      const prev = at > 0 ? lower.charCodeAt(at - 1) : 0;
      const next = at + term.length < lower.length ? lower.charCodeAt(at + term.length) : 0;
      const wordChar = (ch: number): boolean => (ch >= 48 && ch <= 57) || (ch >= 97 && ch <= 122);
      if (!wordChar(prev) && !wordChar(next)) {
        result += before + '<mark>' + out.slice(at, at + term.length) + '</mark>';
        i = at + term.length;
      } else {
        result += before + out.slice(at, at + 1);
        i = at + 1;
      }
    }
    out = result;
  }
  return out;
}

/**
 * The search subsystem: local FTS index, crawler, external source adapters, hybrid ranking, live verification and caching.
 */
/** Result of {@link SearchService.fetchDocument}. */
export interface FetchedDocument {
  /** Final URL after redirects. */
  url: string;
  status: number;
  fetchedAt: string;
  /** True when the body exceeded `crawler.maxBytes` and was cut. */
  truncated: boolean;
  redirects: string[];
  document: ExtractedDocument;
}

export class SearchService {
  readonly fetcher: SafeFetcher;
  readonly robots: RobotsCache;
  readonly index: SearchIndexBackend;
  readonly crawler: Crawler;
  private readonly db: Database;
  private readonly sources = new Map<string, SearchSourceAdapter>();
  private readonly logger: Logger;
  private readonly config: BashirWebConfig;

  constructor(options: SearchServiceOptions) {
    this.config = options.config;
    this.logger = options.logger ?? silentLogger;
    const c = options.config.crawler;
    this.fetcher = new SafeFetcher(options.policy, {
      userAgent: c.userAgent,
      timeout: c.timeout,
      maxBytes: c.maxBytes,
      maxRedirects: options.config.network.maxRedirects,
    });
    this.robots = new RobotsCache(this.fetcher, c.userAgent);
    const dir = options.directory ?? join(options.config.runtime.dataDir, 'search');
    const memory = dir === ':memory:';
    if (options.index) this.index = options.index;
    else if (options.config.search.indexBackend === 'postgres') {
      if (!options.config.search.postgresUrl) throw new SearchError('search.postgresUrl is required for the Postgres index backend');
      this.index = new PostgresSearchIndex({ connectionString: options.config.search.postgresUrl });
    } else this.index = new SqliteSearchIndex(memory ? ':memory:' : join(dir, 'index.db'));
    this.db = openDatabase(memory ? ':memory:' : join(dir, 'meta.db'));
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS search_cache (key TEXT PRIMARY KEY, response TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);`,
    );
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS search_history (id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT NOT NULL, mode TEXT NOT NULL, result_count INTEGER NOT NULL, created_at TEXT NOT NULL);`,
    );
    this.db.prepare('DELETE FROM search_history WHERE id <= (SELECT MAX(id) - ? FROM search_history)').run(1000);
    this.crawler = new Crawler({
      fetcher: this.fetcher,
      robots: this.robots,
      events: options.events,
      logger: this.logger,
      defaults: c,
      db: this.db,
      ...(options.renderer ? { renderer: options.renderer } : {}),
    });
    for (const sc of options.config.search.sources) {
      const adapter = createSourceAdapter(sc, this.fetcher);
      if (adapter) this.sources.set(adapter.name, adapter);
    }
  }

  /** Registers a custom search source adapter. */
  registerSource(adapter: SearchSourceAdapter): void {
    if (this.sources.has(adapter.name)) throw new SearchError(`A source named "${adapter.name}" is already registered`);
    this.sources.set(adapter.name, adapter);
  }

  unregisterSource(name: string): boolean {
    return this.sources.delete(name);
  }

  listSources(): Array<{ name: string; type: string }> {
    return [...this.sources.values()].map((s) => ({ name: s.name, type: s.type }));
  }

  async sourceHealth(signal?: AbortSignal): Promise<Array<{ name: string; type: string; ok: boolean; message: string }>> {
    return Promise.all(
      [...this.sources.values()].map(async (s) => {
        const h = s.health ? await s.health(signal) : { ok: true, message: 'no health check available' };
        return { name: s.name, type: s.type, ...h };
      }),
    );
  }

  private cacheKey(query: string, mode: SearchMode, o: SearchOptions, limit: number, page: number): string {
    const payload = JSON.stringify([
      normalizeText(query),
      mode,
      limit,
      page,
      o.domains ?? [],
      o.excludeDomains ?? [],
      o.language ?? '',
      o.timeRange ?? '',
      o.sources ?? [],
      o.liveFetch ?? 3,
      o.perDomainLimit ?? 0,
    ]);
    return createHash('sha256').update(payload).digest('hex');
  }

  clearCache(): number {
    const r = this.db.prepare('DELETE FROM search_cache').run();
    return Number(r.changes);
  }

  /** Runs a search. See {@link SearchOptions} for modes. */
  async search(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
    if (!this.config.search.enabled) throw new ConfigurationError('Search is disabled by configuration (search.enabled=false)');
    const started = Date.now();
    const q = query.trim();
    if (!q) throw new SearchError('Query must not be empty');
    if (q.length > 1000) throw new SearchError('Query is too long (max 1000 characters)');
    const mode = options.mode ?? this.config.search.mode;
    const limit = Math.min(Math.max(options.limit ?? this.config.search.defaultLimit, 1), 100);
    const page = Math.max(1, Math.floor(options.page ?? 1));
    const ttl = this.config.search.cacheTtl;
    const useCache = (options.cache ?? true) && ttl > 0;
    const key = this.cacheKey(q, mode, options, limit, page);
    if (useCache) {
      const row = this.db.prepare('SELECT response, expires_at FROM search_cache WHERE key = ?').get(key) as
        { response: string; expires_at: number } | undefined;
      if (row && row.expires_at > Date.now()) {
        const cached = JSON.parse(row.response) as SearchResponse;
        return { ...cached, cached: true, durationMs: Date.now() - started, results: cached.results.map((r) => ({ ...r, source: 'cache' as const })) };
      }
    }

    const warnings: string[] = [];
    const providers: ProviderStatus[] = [];
    const lists: Array<{ provider: string; origin: 'index' | 'source'; weight: number; total: number | null; items: SearchResult[] }> = [];
    const selected = [...this.sources.values()].filter((s) => !options.sources?.length || options.sources.includes(s.name));
    const wantIndex = mode === 'local' || mode === 'hybrid' || (mode === 'live' && selected.length === 0);
    const wantSources = mode === 'sources' || mode === 'hybrid' || mode === 'live';
    if (mode === 'sources' && selected.length === 0)
      throw new SearchError('No search sources are configured', { hint: 'Add a SearXNG source to search.sources in your config, or use mode "local".' });
    if (options.sources?.length) {
      for (const name of options.sources) if (!this.sources.has(name)) warnings.push(`Unknown source "${name}"`);
    }

    const tasks: Array<Promise<void>> = [];
    if (wantIndex) {
      tasks.push(
        (async () => {
          const t0 = Date.now();
          try {
            const r = await this.index.query(q, {
              limit,
              offset: (page - 1) * limit,
              ...(options.domains ? { domains: options.domains } : {}),
              ...(options.excludeDomains ? { excludeDomains: options.excludeDomains } : {}),
              ...(options.language ? { language: options.language } : {}),
              ...(options.perDomainLimit ? { perDomainLimit: options.perDomainLimit } : {}),
            });
            lists.push({
              provider: 'local-index',
              origin: 'index',
              weight: 1,
              total: r.total,
              items: r.hits.map((h, i) => ({
                title: h.doc.title || h.doc.url,
                url: h.doc.url,
                domain: h.doc.domain,
                snippet: h.snippet,
                source: 'index',
                origin: 'index',
                providers: ['local-index'],
                rank: i + 1,
                score: h.score,
                publishedAt: h.doc.publishedAt,
                fetchedAt: h.doc.fetchedAt,
                engines: [],
              })),
            });
            providers.push({ name: 'local-index', kind: 'index', status: 'ok', count: r.hits.length, durationMs: Date.now() - t0 });
          } catch (error) {
            providers.push({ name: 'local-index', kind: 'index', status: 'error', count: 0, durationMs: Date.now() - t0, error: (error as Error).message });
          }
        })(),
      );
    }
    if (wantSources) {
      const weights = new Map(this.config.search.sources.map((s) => [s.name, s.weight ?? 1]));
      for (const src of selected) {
        tasks.push(
          (async () => {
            const t0 = Date.now();
            try {
              const r = await src.search({
                query: q,
                page,
                limit,
                ...(options.language ? { language: options.language } : {}),
                ...(options.timeRange ? { timeRange: options.timeRange } : {}),
                ...(options.signal ? { signal: options.signal } : {}),
              });
              const filtered = r.results.filter((x) => this.domainAllowed(x.url, options));
              const provider = `${src.type}:${src.name}`;
              lists.push({
                provider,
                origin: 'source',
                weight: weights.get(src.name) ?? 1,
                total: r.total,
                items: filtered.map((x, i) => this.fromSource(x, provider, i + 1)),
              });
              providers.push({ name: src.name, kind: 'source', status: 'ok', count: filtered.length, durationMs: Date.now() - t0 });
            } catch (error) {
              providers.push({ name: src.name, kind: 'source', status: 'error', count: 0, durationMs: Date.now() - t0, error: (error as Error).message });
            }
          })(),
        );
      }
    }
    await Promise.all(tasks);
    const attempted = providers.length;
    const failed = providers.filter((p) => p.status === 'error');
    if (attempted > 0 && failed.length === attempted) {
      throw new SearchError(`All search providers failed: ${failed.map((f) => `${f.name}: ${f.error}`).join('; ')}`, {
        retryable: true,
        details: { providers },
      });
    }
    for (const f of failed) warnings.push(`Provider "${f.name}" failed: ${f.error}`);

    let results = this.fuse(lists).slice(0, limit);
    if (mode === 'live') results = await this.verifyLive(q, results, options, providers, warnings);
    results = results.map((r, i) => ({ ...r, rank: i + 1 }));
    const hlTerms = this.highlightTerms(q);
    if (hlTerms.length) {
      results = results.map((r) => ({
        ...r,
        highlights: { title: highlightText(r.title, hlTerms), snippet: highlightText(r.snippet, hlTerms) },
      }));
    }
    const total = lists.length === 1 ? (lists[0]?.total ?? null) : null;
    const response: SearchResponse = {
      query: q,
      mode,
      page,
      limit,
      total,
      results,
      providers,
      cached: false,
      generatedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      warnings,
    };
    if (useCache && failed.length === 0) {
      this.db
        .prepare('INSERT OR REPLACE INTO search_cache (key, response, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(key, JSON.stringify(response), Date.now(), Date.now() + ttl);
      this.db.prepare('DELETE FROM search_cache WHERE expires_at < ?').run(Date.now());
    }
    try {
      this.db
        .prepare('INSERT INTO search_history (query, mode, result_count, created_at) VALUES (?, ?, ?, ?)')
        .run(q, mode, response.results.length, new Date().toISOString());
      this.db.prepare('DELETE FROM search_history WHERE id <= (SELECT MAX(id) - ? FROM search_history)').run(1000);
    } catch {
      // History is best-effort; never fail a search because recording it failed.
    }
    return response;
  }

  /**
   * Returns query suggestions derived from recent search history. When the
   * prefix is non-empty, only history entries whose query starts with it
   * (case-insensitive) are considered; otherwise the most recent queries are
   * returned. Results are de-duplicated, most recent first.
   */
  suggest(prefix: string, limit = 8): string[] {
    const p = prefix.trim().toLowerCase();
    const rows = this.db.prepare('SELECT query, created_at FROM search_history ORDER BY id DESC LIMIT 200').all() as Array<{
      query: string;
      created_at: string;
    }>;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of rows) {
      const q = r.query;
      if (seen.has(q)) continue;
      if (p && !q.toLowerCase().startsWith(p)) continue;
      seen.add(q);
      out.push(q);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Recent search history (most recent first). */
  searchHistory(limit = 20): Array<{ query: string; mode: string; resultCount: number; createdAt: string }> {
    const rows = this.db.prepare('SELECT query, mode, result_count, created_at FROM search_history ORDER BY id DESC LIMIT ?').all(limit) as Array<{
      query: string;
      mode: string;
      result_count: number;
      created_at: string;
    }>;
    return rows.map((r) => ({ query: r.query, mode: r.mode, resultCount: r.result_count, createdAt: r.created_at }));
  }

  /** Extracts highlightable terms (alphanumeric, length > 1) from a query. */
  private highlightTerms(query: string): string[] {
    return query
      .replace(/"([^"]+)"/g, ' $1 ')
      .replace(/(^|\s)site:([^\s]+)/gi, ' ')
      .replace(/(^|\s)-(\S+)/g, ' ')
      .split(/\s+/)
      .map((t) => t.toLowerCase())
      .filter((t) => /^[a-z0-9]+$/.test(t) && t.length > 1);
  }

  private domainAllowed(url: string, o: SearchOptions): boolean {
    let d: string;
    try {
      d = getDomain(url);
    } catch {
      return false;
    }
    const m = (x: string) => d === x || d.endsWith(`.${x}`);
    if (o.domains?.length && !o.domains.some(m)) return false;
    if (o.excludeDomains?.some(m)) return false;
    return true;
  }

  private fromSource(x: SourceResult, provider: string, rank: number): SearchResult {
    let domain = '';
    try {
      domain = getDomain(x.url);
    } catch {
      /* filtered earlier */
    }
    return {
      title: x.title,
      url: x.url,
      domain,
      snippet: x.snippet,
      source: 'source',
      origin: 'source',
      providers: [provider],
      rank,
      score: x.score,
      publishedAt: x.publishedAt,
      fetchedAt: null,
      engines: x.engines,
    };
  }

  /** Merges ranked lists with weighted Reciprocal Rank Fusion, deduplicating by normalised URL. */
  private fuse(lists: Array<{ provider: string; weight: number; items: SearchResult[] }>): SearchResult[] {
    if (lists.length === 1) return lists[0]!.items;
    const merged = new Map<string, { r: SearchResult; fused: number }>();
    for (const list of lists) {
      list.items.forEach((item, i) => {
        const key = resultKey(item.url);
        const contribution = list.weight / (RRF_K + i + 1);
        const existing = merged.get(key);
        if (!existing) {
          merged.set(key, { r: { ...item }, fused: contribution });
          return;
        }
        existing.fused += contribution;
        existing.r.providers = [...new Set([...existing.r.providers, ...item.providers])];
        existing.r.engines = [...new Set([...existing.r.engines, ...item.engines])];
        // Prefer locally-indexed metadata (we fetched it ourselves).
        if (item.origin === 'index' && existing.r.origin !== 'index') existing.r = { ...item, providers: existing.r.providers, engines: existing.r.engines };
        if (!existing.r.publishedAt && item.publishedAt) existing.r.publishedAt = item.publishedAt;
        if (!existing.r.snippet && item.snippet) existing.r.snippet = item.snippet;
      });
    }
    return [...merged.values()].sort((a, b) => b.fused - a.fused).map((m) => m.r);
  }

  /** Fetches the top results live, replacing snippets/titles/dates with what the page actually says. */
  private async verifyLive(
    query: string,
    results: SearchResult[],
    options: SearchOptions,
    providers: ProviderStatus[],
    warnings: string[],
  ): Promise<SearchResult[]> {
    const n = Math.min(Math.max(options.liveFetch ?? 3, 0), 10);
    const t0 = Date.now();
    const sem = new Semaphore(3);
    let ok = 0;
    const out = [...results];
    await Promise.all(
      out.slice(0, n).map((r, i) =>
        sem.run(async () => {
          try {
            if (this.config.crawler.respectRobots) {
              const v = await this.robots.isAllowed(r.url);
              if (!v.allowed) {
                warnings.push(`Live fetch skipped for ${redactUrl(r.url)}: ${v.reason}`);
                return;
              }
            }
            const res = await this.fetcher.fetch(r.url, { ...(options.signal ? { signal: options.signal } : {}) });
            if (res.status >= 400 || !/html/i.test(res.contentType)) {
              warnings.push(`Live fetch of ${redactUrl(r.url)} returned ${res.status >= 400 ? `HTTP ${res.status}` : res.contentType.split(';')[0]}`);
              return;
            }
            const doc = extractDocument(res.body, { url: res.url });
            out[i] = {
              ...r,
              url: res.url,
              domain: getDomain(res.url),
              title: doc.title || r.title,
              snippet: bestPassage(doc, query),
              source: 'live',
              origin: 'live',
              publishedAt: doc.metadata.publishedAt ?? r.publishedAt,
              fetchedAt: res.fetchedAt,
            };
            ok++;
            if (options.indexLive) await this.index.upsert(this.toIndexInput(doc, res.url, res.fetchedAt, 'live'));
          } catch (error) {
            warnings.push(`Live fetch of ${redactUrl(r.url)} failed: ${(error as Error).message}`);
          }
        }),
      ),
    );
    providers.push({
      name: 'live-fetch',
      kind: 'live',
      status: n === 0 ? 'skipped' : ok > 0 || out.length === 0 ? 'ok' : 'error',
      count: ok,
      durationMs: Date.now() - t0,
    });
    return out;
  }

  private toIndexInput(doc: ExtractedDocument, url: string, fetchedAt: string, source: string): IndexDocumentInput {
    return {
      url,
      title: doc.title,
      description: doc.metadata.description,
      content: doc.text,
      canonicalUrl: doc.metadata.canonicalUrl,
      language: doc.metadata.language,
      publishedAt: doc.metadata.publishedAt,
      author: doc.metadata.author,
      source,
      fetchedAt,
      metadata: { siteName: doc.metadata.siteName, headings: doc.headings.slice(0, 20).map((h) => h.text) },
    };
  }

  /** Starts a crawl whose pages are added to the local index (unless `index: false` or the page is noindex). */
  crawl(options: CrawlOptions & { index?: boolean }): CrawlJob {
    if (!this.config.crawler.enabled) throw new ConfigurationError('Crawling is disabled by configuration (crawler.enabled=false)');
    const { index = true, onPage, ...rest } = options;
    return this.crawler.start({
      ...rest,
      onPage: async (page) => {
        if (index && !page.noindex && page.document.text.trim()) {
          try {
            await this.index.upsert(this.toIndexInput(page.document, page.url, page.fetchedAt, 'crawler'));
          } catch (error) {
            this.logger.warn('index upsert failed', { url: redactUrl(page.url), error: (error as Error).message });
          }
        }
        await onPage?.(page);
      },
    });
  }

  /**
   * Fetches one URL over HTTP (network policy enforced, robots.txt respected unless disabled)
   * and extracts it. No browser is used, so client-rendered content is not executed.
   */
  async fetchDocument(url: string, options: { respectRobots?: boolean; signal?: AbortSignal } = {}): Promise<FetchedDocument> {
    if (options.respectRobots ?? this.config.crawler.respectRobots) {
      const v = await this.robots.isAllowed(url);
      if (!v.allowed) throw new SearchError(`Not fetching ${redactUrl(url)}: ${v.reason}`, { details: { robots: true } });
    }
    const res = await this.fetcher.fetch(url, { ...(options.signal ? { signal: options.signal } : {}) });
    if (res.status >= 400)
      throw new SearchError(`Fetching ${redactUrl(url)} returned HTTP ${res.status}`, { retryable: res.status >= 500 || res.status === 429 });
    if (!/html|xml/i.test(res.contentType)) throw new SearchError(`Unsupported content type for extraction: ${res.contentType || 'unknown'}`);
    return {
      url: res.url,
      status: res.status,
      fetchedAt: res.fetchedAt,
      truncated: res.truncated,
      redirects: res.redirects,
      document: extractDocument(res.body, { url: res.url }),
    };
  }

  /** Fetches one URL and adds it to the index. */
  async indexUrl(url: string, options: { respectRobots?: boolean; signal?: AbortSignal } = {}): Promise<IndexResult & { url: string; title: string }> {
    const f = await this.fetchDocument(url, options);
    const r = await this.index.upsert(this.toIndexInput(f.document, f.url, f.fetchedAt, 'manual'));
    return { ...r, url: f.url, title: f.document.title };
  }

  /** Adds an already-extracted document (e.g. from a browser page) to the index. */
  async indexDocument(input: IndexDocumentInput): Promise<IndexResult> {
    return this.index.upsert(input);
  }

  /** Adds HTML (e.g. a rendered page) to the index. */
  async indexHtml(html: string, url: string, source = 'browser'): Promise<IndexResult> {
    const doc = extractDocument(html, { url });
    return this.index.upsert(this.toIndexInput(doc, url, new Date().toISOString(), source));
  }

  stats() {
    return this.index.stats();
  }

  history(limit?: number) {
    return this.crawler.history(limit);
  }

  getCrawl(id: string): CrawlReport | null {
    return this.crawler.getReport(id);
  }

  async close(): Promise<void> {
    for (const job of this.crawler.jobs.values()) job.cancel();
    await Promise.allSettled([...this.crawler.jobs.values()].map((j) => j.done));
    await this.index.close();
    this.db.close();
    this.fetcher.destroy();
  }
}
