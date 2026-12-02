import type { NetworkPolicy, PolicyDecision } from '@bashirweb/security';
import { redactHeaders, redactUrl, type EventBus } from '@bashirweb/core';
import type { PageAdapter, RequestInfo, RouteDecision } from './adapter/types.js';

export interface NetworkEntry {
  id: string;
  url: string;
  method: string;
  resourceType: string;
  isNavigation: boolean;
  startedAt: number;
  status: number | null;
  statusText: string | null;
  durationMs: number | null;
  failed: boolean;
  errorText: string | null;
  blocked: boolean;
  blockedReason: string | null;
  redirectedFrom: string | null;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string> | null;
  contentType: string | null;
  contentLength: number | null;
  fromServiceWorker: boolean;
}

export interface NetworkSummary {
  total: number;
  failed: number;
  blocked: number;
  byType: Record<string, number>;
  byStatus: Record<string, number>;
  totalBytes: number;
  slowest: Array<{ url: string; durationMs: number }>;
}

export type BlockRule = { resourceTypes?: string[]; urlPattern?: RegExp | string; reason?: string };

function patternMatches(pattern: RegExp | string, url: string): boolean {
  if (pattern instanceof RegExp) return pattern.test(url);
  if (pattern.includes('*')) {
    const re = new RegExp(
      `^${pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '§')
        .replace(/\*/g, '[^/]*')
        .replace(/§/g, '.*')}$`,
    );
    return re.test(url);
  }
  return url.includes(pattern);
}

/**
 * Records requests/responses for a page with redaction of sensitive headers and URL parameters,
 * and enforces configurable request blocking rules (resource types and URL patterns).
 */
export class NetworkMonitor {
  private readonly entries = new Map<string, NetworkEntry>();
  private readonly order: string[] = [];
  private readonly rules: BlockRule[] = [];
  private readonly disposers: Array<() => void> = [];
  private routed = false;
  private policy: NetworkPolicy | null = null;
  /** Short-lived cache of resolved-host decisions for request interception (host → decision). */
  private readonly dnsCache = new Map<string, { decision: PolicyDecision; expires: number }>();
  private wsCounter = 0;

  constructor(
    private readonly page: PageAdapter,
    private readonly pageId: string,
    private readonly events: EventBus,
    private readonly maxEntries = 2000,
  ) {
    this.disposers.push(
      page.on('request', (r) => this.onRequest(r)),
      page.on('response', (r) => {
        const e = this.entries.get(r.requestId);
        if (!e) return;
        e.status = r.status;
        e.statusText = r.statusText;
        e.responseHeaders = redactHeaders(r.headers);
        e.contentType = r.headers['content-type'] ?? null;
        const len = r.headers['content-length'];
        e.contentLength = len ? Number(len) : null;
        e.fromServiceWorker = r.fromServiceWorker;
        if (r.headers['x-bashirweb-blocked']) {
          e.blocked = true;
          e.blockedReason = 'network policy (egress proxy)';
        }
        e.durationMs = r.timing.responseEnd >= 0 ? Math.round(r.timing.responseEnd) : Date.now() - e.startedAt;
        this.events.emit('network:response', { pageId: this.pageId, requestId: e.id, url: e.url, status: r.status, duration: e.durationMs });
      }),
      page.on('requestfinished', (r) => {
        const e = this.entries.get(r.requestId);
        if (e && e.durationMs === null) e.durationMs = Date.now() - e.startedAt;
      }),
      page.on('requestfailed', (r) => {
        const e = this.entries.get(r.requestId);
        if (!e) return;
        e.failed = true;
        e.errorText = r.errorText;
        e.durationMs = Date.now() - e.startedAt;
        if (/ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(r.errorText) && !e.blocked) {
          e.blocked = true;
          e.blockedReason ??= 'blocked by client rule';
        }
        if (/ERR_TUNNEL_CONNECTION_FAILED/i.test(r.errorText)) {
          e.blocked = true;
          e.blockedReason ??= 'network policy (egress proxy)';
        }
      }),
    );
  }

  private onRequest(r: RequestInfo): void {
    const entry: NetworkEntry = {
      id: r.id,
      url: redactUrl(r.url),
      method: r.method,
      resourceType: r.resourceType,
      isNavigation: r.isNavigation,
      startedAt: Date.now(),
      status: null,
      statusText: null,
      durationMs: null,
      failed: false,
      errorText: null,
      blocked: false,
      blockedReason: null,
      redirectedFrom: r.redirectedFrom ? redactUrl(r.redirectedFrom) : null,
      requestHeaders: redactHeaders(r.headers),
      responseHeaders: null,
      contentType: null,
      contentLength: null,
      fromServiceWorker: false,
    };
    this.entries.set(r.id, entry);
    this.order.push(r.id);
    if (this.order.length > this.maxEntries) {
      const old = this.order.shift();
      if (old) this.entries.delete(old);
    }
    this.events.emit('network:request', { pageId: this.pageId, requestId: r.id, url: entry.url, method: r.method, resourceType: r.resourceType });
  }

  /** Adds a blocking rule. Installs request interception on first use. */
  async block(rule: BlockRule): Promise<void> {
    this.rules.push(rule);
    await this.ensureRouting();
  }

  /** Removes all blocking rules. */
  async clearBlocks(): Promise<void> {
    this.rules.length = 0;
    if (this.routed) {
      await this.page.unroute();
      this.routed = false;
    }
  }

  private async ensureRouting(): Promise<void> {
    if (this.routed) return;
    this.routed = true;
    await this.page.route(async (req): Promise<RouteDecision> => {
      if (this.policy && /^(https?|wss?):/i.test(req.url)) {
        const decision = await this.checkPolicy(req.url);
        if (!decision.allowed) {
          const reason = `network policy (request interception): ${decision.reason ?? 'blocked'}`;
          const e = this.entries.get(req.id);
          if (e) {
            e.blocked = true;
            e.blockedReason = reason;
          }
          this.events.emit('network:blocked', { pageId: this.pageId, url: redactUrl(req.url), reason });
          return { action: 'abort', errorCode: 'blockedbyclient' };
        }
      }
      for (const rule of this.rules) {
        const typeHit = rule.resourceTypes?.includes(req.resourceType) ?? false;
        const urlHit = rule.urlPattern !== undefined && patternMatches(rule.urlPattern, req.url);
        if (typeHit || urlHit) {
          const e = this.entries.get(req.id);
          if (e) {
            e.blocked = true;
            e.blockedReason = rule.reason ?? (typeHit ? `resource type ${req.resourceType} blocked` : 'URL pattern blocked');
          }
          return { action: 'abort', errorCode: 'blockedbyclient' };
        }
      }
      return { action: 'continue' };
    });
  }

  /**
   * Enforces a network policy by intercepting every request. Used when the browser is not behind
   * the egress proxy (e.g. connected via `connect()`). HTTP(S) requests and WebSockets are checked
   * statically and after resolving the host's DNS records, so internal hostnames are caught. The browser
   * still resolves the name itself afterwards, so a DNS-rebinding race remains possible; only the
   * egress proxy (launched browsers) pins the checked address.
   */
  async enforcePolicy(policy: NetworkPolicy): Promise<void> {
    const first = this.policy === null;
    this.policy = policy;
    this.dnsCache.clear();
    await this.ensureRouting();
    if (first && this.page.routeWebSockets) {
      await this.page.routeWebSockets(async (url) => {
        const current = this.policy;
        if (!current) return true;
        const decision = await this.checkPolicy(url);
        if (!decision.allowed) this.recordBlockedWebSocket(url, `network policy (request interception): ${decision.reason ?? 'blocked'}`);
        return decision.allowed;
      });
    }
  }

  /** Static URL check plus DNS resolution of the host (cached for a few seconds per host). */
  private async checkPolicy(url: string): Promise<PolicyDecision> {
    const policy = this.policy!;
    const staticDecision = policy.checkUrl(url);
    if (!staticDecision.allowed) return staticDecision;
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      return { allowed: false, reason: 'invalid URL' };
    }
    const now = Date.now();
    const cached = this.dnsCache.get(host);
    if (cached && cached.expires > now) return cached.decision;
    const decision = await policy.checkUrlResolved(url);
    if (this.dnsCache.size > 500) this.dnsCache.clear();
    this.dnsCache.set(host, { decision, expires: now + 10_000 });
    return decision;
  }

  private recordBlockedWebSocket(url: string, reason: string): void {
    const id = `ws-${++this.wsCounter}`;
    const safeUrl = redactUrl(url);
    this.entries.set(id, {
      id,
      url: safeUrl,
      method: 'GET',
      resourceType: 'websocket',
      isNavigation: false,
      startedAt: Date.now(),
      status: null,
      statusText: null,
      durationMs: 0,
      failed: true,
      errorText: 'WebSocket closed (1008)',
      blocked: true,
      blockedReason: reason,
      redirectedFrom: null,
      requestHeaders: {},
      responseHeaders: null,
      contentType: null,
      contentLength: null,
      fromServiceWorker: false,
    });
    this.order.push(id);
    this.events.emit('network:blocked', { pageId: this.pageId, url: safeUrl, reason });
  }

  /** Returns recorded entries (oldest first), optionally filtered. */
  list(filter: { resourceType?: string; failedOnly?: boolean; urlIncludes?: string; limit?: number } = {}): NetworkEntry[] {
    let out = this.order.map((id) => this.entries.get(id)).filter((e): e is NetworkEntry => Boolean(e));
    if (filter.resourceType) out = out.filter((e) => e.resourceType === filter.resourceType);
    if (filter.failedOnly) out = out.filter((e) => e.failed || (e.status !== null && e.status >= 400));
    if (filter.urlIncludes) out = out.filter((e) => e.url.includes(filter.urlIncludes!));
    if (filter.limit) out = out.slice(-filter.limit);
    return out.map((e) => ({ ...e }));
  }

  /** Failed requests: network errors and HTTP status >= 400. */
  failures(): NetworkEntry[] {
    return this.list({ failedOnly: true });
  }

  summary(): NetworkSummary {
    const all = this.list();
    const byType: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    let totalBytes = 0;
    for (const e of all) {
      byType[e.resourceType] = (byType[e.resourceType] ?? 0) + 1;
      const key = e.status === null ? (e.failed ? 'failed' : 'pending') : `${Math.floor(e.status / 100)}xx`;
      byStatus[key] = (byStatus[key] ?? 0) + 1;
      totalBytes += e.contentLength ?? 0;
    }
    const slowest = all
      .filter((e) => e.durationMs !== null)
      .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
      .slice(0, 5)
      .map((e) => ({ url: e.url, durationMs: e.durationMs ?? 0 }));
    return {
      total: all.length,
      failed: all.filter((e) => e.failed || (e.status ?? 0) >= 400).length,
      blocked: all.filter((e) => e.blocked).length,
      byType,
      byStatus,
      totalBytes,
      slowest,
    };
  }

  clear(): void {
    this.entries.clear();
    this.order.length = 0;
  }

  dispose(): void {
    for (const d of this.disposers.splice(0)) d();
  }
}
