import type { SafeFetcher } from './fetcher.js';

export interface RobotsGroup {
  agents: string[];
  rules: Array<{ allow: boolean; pattern: string }>;
  crawlDelay: number | null;
}

export interface RobotsTxt {
  groups: RobotsGroup[];
  sitemaps: string[];
}

/** Parses robots.txt according to RFC 9309 (plus the common Crawl-delay and Sitemap extensions). */
export function parseRobotsTxt(text: string): RobotsTxt {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      if (key === 'disallow' && value === '') continue; // empty disallow = allow all
      current.rules.push({ allow: key === 'allow', pattern: value });
    } else if (key === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return { groups, sitemaps };
}

function patternToRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Selects the group for a user agent: the most specific product-token match, else "*". */
export function groupFor(robots: RobotsTxt, userAgent: string): RobotsGroup[] {
  const token = (userAgent.split('/')[0] ?? userAgent).toLowerCase().trim();
  const specific = robots.groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)));
  if (specific.length) return specific;
  return robots.groups.filter((g) => g.agents.includes('*'));
}

/** Evaluates a path: the longest matching rule wins; Allow wins ties. */
export function isPathAllowed(robots: RobotsTxt, userAgent: string, pathWithQuery: string): boolean {
  const groups = groupFor(robots, userAgent);
  let best: { allow: boolean; length: number } | null = null;
  let decodedPath = pathWithQuery;
  try {
    decodedPath = decodeURI(pathWithQuery);
  } catch {
    /* keep raw */
  }
  for (const g of groups) {
    for (const rule of g.rules) {
      if (!rule.pattern) continue;
      const re = patternToRegex(rule.pattern);
      if (re.test(pathWithQuery) || re.test(decodedPath)) {
        const length = rule.pattern.length;
        if (!best || length > best.length || (length === best.length && rule.allow)) best = { allow: rule.allow, length };
      }
    }
  }
  return best ? best.allow : true;
}

export function crawlDelayFor(robots: RobotsTxt, userAgent: string): number | null {
  const delays = groupFor(robots, userAgent)
    .map((g) => g.crawlDelay)
    .filter((d): d is number => d !== null);
  return delays.length ? Math.max(...delays) : null;
}

export interface RobotsStatus {
  origin: string;
  status: 'ok' | 'missing' | 'unreachable' | 'error';
  fetchedAt: string;
  robots: RobotsTxt;
  /** RFC 9309: unreachable (5xx/network) robots.txt means "disallow everything" for now. */
  disallowAll: boolean;
}

/** Fetches and caches robots.txt per origin. */
export class RobotsCache {
  private readonly cache = new Map<string, { status: RobotsStatus; expires: number }>();
  private readonly inflight = new Map<string, Promise<RobotsStatus>>();

  constructor(
    private readonly fetcher: SafeFetcher,
    private readonly userAgent: string,
    private readonly ttlMs = 3600_000,
  ) {}

  async get(url: string): Promise<RobotsStatus> {
    const origin = new URL(url).origin;
    const hit = this.cache.get(origin);
    if (hit && hit.expires > Date.now()) return hit.status;
    const pending = this.inflight.get(origin);
    if (pending) return pending;
    const p = this.load(origin).finally(() => this.inflight.delete(origin));
    this.inflight.set(origin, p);
    return p;
  }

  private async load(origin: string): Promise<RobotsStatus> {
    let status: RobotsStatus;
    try {
      const res = await this.fetcher.fetch(`${origin}/robots.txt`, { accept: 'text/plain,*/*', maxBytes: 512 * 1024, timeout: 10_000 });
      if (res.status >= 200 && res.status < 300)
        status = { origin, status: 'ok', fetchedAt: res.fetchedAt, robots: parseRobotsTxt(res.body), disallowAll: false };
      else if (res.status >= 400 && res.status < 500)
        status = { origin, status: 'missing', fetchedAt: res.fetchedAt, robots: { groups: [], sitemaps: [] }, disallowAll: false };
      else status = { origin, status: 'unreachable', fetchedAt: res.fetchedAt, robots: { groups: [], sitemaps: [] }, disallowAll: true };
    } catch (error) {
      // The network policy forbids this origin: that is about the target, not robots.txt. Surface the
      // SecurityError so callers report "blocked" (403 over HTTP) instead of a robots.txt problem.
      if ((error as Error).name === 'SecurityError') throw error;
      status = {
        origin,
        status: 'unreachable',
        fetchedAt: new Date().toISOString(),
        robots: { groups: [], sitemaps: [] },
        disallowAll: true,
      };
    }
    this.cache.set(origin, { status, expires: Date.now() + (status.status === 'unreachable' ? 5 * 60_000 : this.ttlMs) });
    return status;
  }

  async isAllowed(url: string): Promise<{ allowed: boolean; reason: string }> {
    const status = await this.get(url);
    if (status.disallowAll) return { allowed: false, reason: `robots.txt ${status.status}` };
    const u = new URL(url);
    const allowed = isPathAllowed(status.robots, this.userAgent, `${u.pathname}${u.search}`);
    return { allowed, reason: allowed ? 'allowed by robots.txt' : 'disallowed by robots.txt' };
  }

  async crawlDelayMs(url: string): Promise<number | null> {
    const status = await this.get(url);
    const d = crawlDelayFor(status.robots, this.userAgent);
    return d === null ? null : Math.min(d, 60) * 1000;
  }

  snapshot(): RobotsStatus[] {
    return [...this.cache.values()].map((v) => v.status);
  }
}
