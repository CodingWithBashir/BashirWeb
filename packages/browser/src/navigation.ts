import { NavigationError, SecurityError, TimeoutError, isTransientNetworkError, redactUrl, retry, toBashirWebError, type EventBus } from '@dream_engine/core';
import type { NetworkPolicy } from '@dream_engine/security';
import type { PageAdapter, ResponseInfo, WaitUntil } from './adapter/types.js';

export interface NavigationPolicy {
  /** Lifecycle event that marks navigation completion (default "load"). */
  waitUntil?: WaitUntil;
  /** Timeout in ms. */
  timeout?: number;
  /** Retry transient network failures (default 1 retry). Never retries HTTP error statuses. */
  retries?: number;
  /** Treat HTTP status >= 400 as an error (default false — the response is returned with `ok: false`). */
  failOnHttpError?: boolean;
  /** Maximum allowed redirects (default from config). */
  maxRedirects?: number;
  referer?: string;
  signal?: AbortSignal;
}

export interface NavigationResult {
  url: string;
  requestedUrl: string;
  status: number | null;
  ok: boolean;
  redirects: string[];
  durationMs: number;
  /** True when the navigation started a file download instead of rendering a page. */
  download: { suggestedFilename: string } | null;
  /** True when the URL changed without a document load (SPA / same-document navigation). */
  sameDocument: boolean;
}

export interface HistoryEntry {
  url: string;
  time: string;
  kind: 'goto' | 'reload' | 'back' | 'forward' | 'spa' | 'link' | 'redirect';
  status: number | null;
}

/**
 * Navigation manager: policy-checked navigation with redirect tracking, transient-failure retries,
 * download detection, SPA URL-change detection and a navigation history.
 */
export class NavigationManager {
  readonly history: HistoryEntry[] = [];
  private readonly disposers: Array<() => void> = [];
  private readonly urlWaiters = new Set<(url: string) => void>();

  constructor(
    private readonly page: PageAdapter,
    private readonly pageId: string,
    private readonly events: EventBus,
    private readonly defaults: { timeout: number; maxRedirects: number },
    private readonly policy: NetworkPolicy | null,
  ) {
    this.disposers.push(
      page.on('framenavigated', ({ url, isMainFrame }) => {
        if (!isMainFrame) return;
        const last = this.history[this.history.length - 1];
        if (last?.url !== redactUrl(url)) {
          this.push({ url, kind: 'link', status: null });
          const entry = this.history[this.history.length - 1]!;
          // Same-document (SPA) navigations keep the original navigation timing entry.
          void page
            .evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.name ?? '', null)
            .then((docUrl) => {
              if (docUrl && docUrl !== url && entry.kind === 'link') entry.kind = 'spa';
            })
            .catch(() => undefined);
        }
        for (const w of this.urlWaiters) w(url);
      }),
    );
  }

  private push(entry: Omit<HistoryEntry, 'time'>): void {
    this.history.push({ ...entry, url: redactUrl(entry.url), time: new Date().toISOString() });
    if (this.history.length > 500) this.history.shift();
  }

  private async checkPolicy(url: string): Promise<void> {
    if (!this.policy) return;
    if (url.startsWith('about:') || url.startsWith('data:') || url.startsWith('blob:')) return;
    await this.policy.assertUrlAllowed(url);
  }

  /** Navigates to a URL under the given policy. */
  async goto(url: string, policy: NavigationPolicy = {}): Promise<NavigationResult> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new NavigationError(`Invalid URL: ${url}`, { details: { url } });
    }
    if (!['http:', 'https:', 'about:', 'data:', 'file:'].includes(parsed.protocol)) {
      throw new SecurityError(`Navigation to ${parsed.protocol} URLs is not permitted`, { details: { url } });
    }
    if (parsed.protocol === 'file:' && this.policy) throw new SecurityError('Navigation to file: URLs is not permitted by the network policy');
    await this.checkPolicy(url);
    const started = Date.now();
    const timeout = policy.timeout ?? this.defaults.timeout;
    this.events.emit('navigation:started', { pageId: this.pageId, url: redactUrl(url) });
    let download: { suggestedFilename: string } | null = null;
    const offDownload = this.page.on('download', (d) => {
      download = { suggestedFilename: d.suggestedFilename() };
    });
    try {
      const response = await retry(
        async () => {
          try {
            const opts: { waitUntil: WaitUntil; timeout: number; referer?: string } = { waitUntil: policy.waitUntil ?? 'load', timeout };
            if (policy.referer) opts.referer = policy.referer;
            return await this.page.goto(url, opts);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/Download is starting|net::ERR_ABORTED/.test(message) && download) return null;
            if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED/.test(message)) {
              throw new SecurityError(`Navigation blocked by network policy: ${redactUrl(url)}`, { cause: error, details: { url } });
            }
            const e = toBashirWebError(error, 'NAVIGATION');
            if (e instanceof TimeoutError)
              throw new TimeoutError(`Navigation to ${redactUrl(url)} timed out after ${timeout}ms`, {
                cause: error,
                details: { url, timeout },
                retryable: false,
              });
            throw new NavigationError(`Navigation to ${redactUrl(url)} failed: ${e.message}`, {
              cause: error,
              retryable: isTransientNetworkError(error),
              details: { url },
            });
          }
        },
        { attempts: (policy.retries ?? 1) + 1, delay: 300, ...(policy.signal ? { signal: policy.signal } : {}) },
      );
      const result = this.toResult(url, response, started, download);
      if (result.redirects.length > (policy.maxRedirects ?? this.defaults.maxRedirects)) {
        throw new NavigationError(`Too many redirects (${result.redirects.length})`, { details: { url, redirects: result.redirects } });
      }
      // Validate the final destination too (redirect targets are also enforced by the egress proxy).
      if (this.policy && /^https?:/.test(result.url)) {
        const decision = this.policy.checkUrl(result.url);
        if (!decision.allowed) {
          await this.page.goto('about:blank').catch(() => undefined);
          throw new SecurityError(`Redirect to a forbidden destination was blocked: ${decision.reason ?? ''}`, { details: { url: result.url } });
        }
      }
      for (const r of result.redirects) this.push({ url: r, kind: 'redirect', status: null });
      this.replaceOrPush({ url: result.url, kind: 'goto', status: result.status });
      if (policy.failOnHttpError && !result.ok) {
        throw new NavigationError(`HTTP ${result.status} for ${redactUrl(result.url)}`, { details: { status: result.status, url: result.url } });
      }
      this.events.emit('navigation:completed', {
        pageId: this.pageId,
        url: redactUrl(result.url),
        status: result.status,
        redirects: result.redirects.map(redactUrl),
        duration: result.durationMs,
      });
      return result;
    } catch (error) {
      this.events.emit('navigation:failed', { pageId: this.pageId, url: redactUrl(url), error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      offDownload();
    }
  }

  private replaceOrPush(entry: Omit<HistoryEntry, 'time'>): void {
    const last = this.history[this.history.length - 1];
    if (last && last.url === redactUrl(entry.url) && (last.kind === 'link' || last.kind === 'spa')) {
      last.kind = entry.kind;
      last.status = entry.status;
      return;
    }
    this.push(entry);
  }

  private toResult(requestedUrl: string, response: ResponseInfo | null, started: number, download: { suggestedFilename: string } | null): NavigationResult {
    const finalUrl = this.page.url();
    return {
      url: finalUrl,
      requestedUrl,
      status: response?.status ?? null,
      ok: response ? response.status < 400 : download !== null || finalUrl.startsWith('about:'),
      redirects: response?.redirectChain ?? [],
      durationMs: Date.now() - started,
      download,
      sameDocument: response === null && download === null,
    };
  }

  async reload(policy: NavigationPolicy = {}): Promise<NavigationResult> {
    const started = Date.now();
    const response = await this.wrap(
      () => this.page.reload({ waitUntil: policy.waitUntil ?? 'load', timeout: policy.timeout ?? this.defaults.timeout }),
      'reload',
    );
    this.push({ url: this.page.url(), kind: 'reload', status: response?.status ?? null });
    return this.toResult(this.page.url(), response, started, null);
  }

  async back(policy: NavigationPolicy = {}): Promise<NavigationResult | null> {
    const started = Date.now();
    const before = this.page.url();
    const response = await this.wrap(
      () => this.page.goBack({ waitUntil: policy.waitUntil ?? 'load', timeout: policy.timeout ?? this.defaults.timeout }),
      'back',
    );
    if (!response && this.page.url() === before) return null;
    this.replaceOrPush({ url: this.page.url(), kind: 'back', status: response?.status ?? null });
    return this.toResult(this.page.url(), response, started, null);
  }

  async forward(policy: NavigationPolicy = {}): Promise<NavigationResult | null> {
    const started = Date.now();
    const before = this.page.url();
    const response = await this.wrap(
      () => this.page.goForward({ waitUntil: policy.waitUntil ?? 'load', timeout: policy.timeout ?? this.defaults.timeout }),
      'forward',
    );
    if (!response && this.page.url() === before) return null;
    this.replaceOrPush({ url: this.page.url(), kind: 'forward', status: response?.status ?? null });
    return this.toResult(this.page.url(), response, started, null);
  }

  private async wrap<T>(fn: () => Promise<T>, label: string): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      const e = toBashirWebError(error, 'NAVIGATION');
      if (e instanceof TimeoutError) throw e;
      throw new NavigationError(`${label} failed: ${e.message}`, { cause: error });
    }
  }

  /** Waits until the main-frame URL satisfies the predicate (works for SPA pushState navigations). */
  async waitForUrlChange(options: { timeout?: number; matches?: string | RegExp | ((url: string) => boolean) } = {}): Promise<string> {
    const start = this.page.url();
    const m = options.matches;
    const test = (u: string): boolean => (m === undefined ? u !== start : typeof m === 'string' ? u.includes(m) : m instanceof RegExp ? m.test(u) : m(u));
    if (m !== undefined && test(start)) return start;
    const timeout = options.timeout ?? this.defaults.timeout;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.urlWaiters.delete(waiter);
        reject(new TimeoutError(`URL did not change within ${timeout}ms`, { details: { url: start } }));
      }, timeout);
      const waiter = (u: string) => {
        if (!test(u)) return;
        clearTimeout(timer);
        this.urlWaiters.delete(waiter);
        resolve(u);
      };
      this.urlWaiters.add(waiter);
    });
  }

  /** Waits for the network to become idle (no requests for 500 ms). */
  async waitForNetworkIdle(timeout?: number): Promise<void> {
    try {
      await this.page.waitForLoadState('networkidle', { timeout: timeout ?? this.defaults.timeout });
    } catch (error) {
      throw toBashirWebError(error);
    }
  }

  dispose(): void {
    for (const d of this.disposers.splice(0)) d();
    this.urlWaiters.clear();
  }
}
