import { SearchError, normalizeUrl, sleep, truncate, type SearchSourceConfig } from '@dream_engine/core';
import type { SafeFetcher } from './fetcher.js';

/** A result returned by an external search source, before merging. */
export interface SourceResult {
  title: string;
  url: string;
  snippet: string;
  /** Relevance score reported by the source itself, if it reports one. Never synthesised. */
  score: number | null;
  /** Publication date reported by the source, if any. Never synthesised. */
  publishedAt: string | null;
  /** Upstream engines that contributed this result (e.g. SearXNG engines). */
  engines: string[];
}

export interface SourceQuery {
  query: string;
  page: number;
  limit: number;
  language?: string;
  timeRange?: 'day' | 'week' | 'month' | 'year';
  safeSearch?: 0 | 1 | 2;
  signal?: AbortSignal;
}

export interface SourceResponse {
  results: SourceResult[];
  /** Total result count if the source reports it. */
  total: number | null;
}

/** Interface every search source adapter implements. Register custom adapters with `SearchService.registerSource`. */
export interface SearchSourceAdapter {
  readonly name: string;
  readonly type: string;
  search(query: SourceQuery): Promise<SourceResponse>;
  /** Checks whether the source is reachable and returns usable data. */
  health?(signal?: AbortSignal): Promise<{ ok: boolean; message: string }>;
}

/** Enforces a minimum interval between calls (per source rate limit). */
export class IntervalLimiter {
  private next = 0;
  private chain: Promise<void> = Promise.resolve();
  constructor(private readonly minInterval: number) {}
  async wait(signal?: AbortSignal): Promise<void> {
    if (this.minInterval <= 0) return;
    const run = this.chain.then(async () => {
      const delay = this.next - Date.now();
      if (delay > 0) await sleep(delay, signal);
      this.next = Date.now() + this.minInterval;
    });
    this.chain = run.catch(() => undefined);
    await run;
  }
}

interface SearxngResult {
  url?: unknown;
  title?: unknown;
  content?: unknown;
  score?: unknown;
  publishedDate?: unknown;
  engines?: unknown;
  engine?: unknown;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function isoOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * Adapter for a SearXNG instance (self-hosted, no API key). The instance must have the JSON output format enabled
 * (`search.formats: [html, json]` in settings.yml).
 */
export class SearxngSource implements SearchSourceAdapter {
  readonly type = 'searxng';
  readonly name: string;
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly limiter: IntervalLimiter;

  constructor(
    config: { name: string; url: string; timeout?: number; minInterval?: number },
    private readonly fetcher: SafeFetcher,
  ) {
    if (!config.url) throw new SearchError(`SearXNG source "${config.name}" requires a url`);
    this.name = config.name;
    this.baseUrl = config.url.replace(/\/+$/, '');
    this.timeout = config.timeout ?? 10_000;
    this.limiter = new IntervalLimiter(config.minInterval ?? 1000);
  }

  buildUrl(q: SourceQuery): string {
    const u = new URL(`${this.baseUrl}/search`);
    u.searchParams.set('q', q.query);
    u.searchParams.set('format', 'json');
    u.searchParams.set('pageno', String(Math.max(1, q.page)));
    if (q.language) u.searchParams.set('language', q.language);
    if (q.timeRange) u.searchParams.set('time_range', q.timeRange);
    if (q.safeSearch !== undefined) u.searchParams.set('safesearch', String(q.safeSearch));
    return u.toString();
  }

  /** Parses a SearXNG JSON response body. Exposed for testing. */
  static parse(body: string): SourceResponse {
    let data: { results?: unknown; number_of_results?: unknown };
    try {
      data = JSON.parse(body) as typeof data;
    } catch {
      throw new SearchError('SearXNG returned invalid JSON (is the json format enabled on the instance?)');
    }
    if (!Array.isArray(data.results)) throw new SearchError('SearXNG response has no results array');
    const results: SourceResult[] = [];
    for (const raw of data.results as SearxngResult[]) {
      const url = str(raw.url);
      if (!/^https?:\/\//i.test(url)) continue;
      const engines = Array.isArray(raw.engines) ? raw.engines.filter((e): e is string => typeof e === 'string') : raw.engine ? [str(raw.engine)] : [];
      results.push({
        url,
        title: str(raw.title) || url,
        snippet: truncate(str(raw.content), 400),
        score: typeof raw.score === 'number' && Number.isFinite(raw.score) ? raw.score : null,
        publishedAt: isoOrNull(raw.publishedDate),
        engines,
      });
    }
    const n = typeof data.number_of_results === 'number' && data.number_of_results > 0 ? data.number_of_results : null;
    return { results, total: n };
  }

  async search(q: SourceQuery): Promise<SourceResponse> {
    await this.limiter.wait(q.signal);
    const res = await this.fetcher.fetch(this.buildUrl(q), {
      accept: 'application/json',
      timeout: this.timeout,
      maxBytes: 5 * 1024 * 1024,
      ...(q.signal ? { signal: q.signal } : {}),
    });
    if (res.status === 403)
      throw new SearchError(`SearXNG source "${this.name}" refused the JSON API (HTTP 403). Enable "json" in search.formats.`, { details: { status: 403 } });
    if (res.status === 429)
      throw new SearchError(`SearXNG source "${this.name}" rate-limited the request (HTTP 429)`, { retryable: true, details: { status: 429 } });
    if (res.status >= 400)
      throw new SearchError(`SearXNG source "${this.name}" returned HTTP ${res.status}`, { retryable: res.status >= 500, details: { status: res.status } });
    const parsed = SearxngSource.parse(res.body);
    return { results: parsed.results.slice(0, q.limit), total: parsed.total };
  }

  async health(signal?: AbortSignal): Promise<{ ok: boolean; message: string }> {
    try {
      const r = await this.search({ query: 'test', page: 1, limit: 1, ...(signal ? { signal } : {}) });
      return { ok: true, message: `reachable (${r.results.length} result(s) for probe query)` };
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  }
}

/** Creates adapters for configured sources. `custom` sources must be registered programmatically. */
export function createSourceAdapter(config: SearchSourceConfig, fetcher: SafeFetcher): SearchSourceAdapter | null {
  if (config.enabled === false) return null;
  if (config.type === 'searxng') {
    if (!config.url) throw new SearchError(`SearXNG source "${config.name}" requires a url`);
    return new SearxngSource(
      {
        name: config.name,
        url: config.url,
        ...(config.timeout !== undefined ? { timeout: config.timeout } : {}),
        ...(config.minInterval !== undefined ? { minInterval: config.minInterval } : {}),
      },
      fetcher,
    );
  }
  return null;
}

/** Stable dedupe key for a result URL. */
export function resultKey(url: string): string {
  try {
    return normalizeUrl(url, undefined, { stripWww: true }).replace(/^https?:\/\//, '');
  } catch {
    return url;
  }
}
