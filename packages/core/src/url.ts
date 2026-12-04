import { ValidationError } from './errors.js';

const TRACKING_PARAMS = /^(utm_[a-z]+|gclid|fbclid|mc_cid|mc_eid|msclkid|_ga|_gl|yclid|ref_src)$/i;

export interface NormalizeUrlOptions {
  /** Remove the fragment (#...). Default true. */
  stripHash?: boolean;
  /** Remove common tracking query parameters. Default true. */
  stripTracking?: boolean;
  /** Sort query parameters alphabetically. Default true. */
  sortQuery?: boolean;
  /** Remove a trailing slash from non-root paths. Default true. */
  stripTrailingSlash?: boolean;
  /** Remove "www." prefix. Default false (it can be a different host). */
  stripWww?: boolean;
}

/**
 * Normalises a URL for deduplication: lowercases scheme/host, removes default ports,
 * resolves dot segments, strips fragments and tracking params, and sorts the query.
 */
export function normalizeUrl(input: string, base?: string, options: NormalizeUrlOptions = {}): string {
  const { stripHash = true, stripTracking = true, sortQuery = true, stripTrailingSlash = true, stripWww = false } = options;
  let url: URL;
  try {
    url = base ? new URL(input, base) : new URL(input);
  } catch {
    throw new ValidationError(`Invalid URL: ${input}`, { details: { input } });
  }
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (stripWww && url.hostname.startsWith('www.')) url.hostname = url.hostname.slice(4);
  if ((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')) url.port = '';
  if (stripHash) url.hash = '';
  if (stripTracking) {
    for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  }
  if (sortQuery) url.searchParams.sort();
  if (stripTrailingSlash && url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '');
  }
  // Decode unreserved percent-encodings for consistency.
  url.pathname = url.pathname.replace(/%([0-9A-Fa-f]{2})/g, (m, hex: string) => {
    const ch = String.fromCharCode(parseInt(hex, 16));
    return /[A-Za-z0-9\-._~]/.test(ch) ? ch : m.toUpperCase();
  });
  let out = url.toString();
  if (url.search === '' && out.endsWith('?')) out = out.slice(0, -1);
  return out;
}

/** Returns true for http(s) URLs. */
export function isHttpUrl(input: string): boolean {
  try {
    const u = new URL(input);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Returns the hostname of a URL (lowercase), or an empty string if invalid. */
export function getDomain(input: string): string {
  try {
    return new URL(input).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Returns true when two URLs share the same registrable host (exact host or subdomain match). */
export function isSameSite(a: string, b: string, includeSubdomains = true): boolean {
  const ha = getDomain(a);
  const hb = getDomain(b);
  if (!ha || !hb) return false;
  if (ha === hb) return true;
  if (!includeSubdomains) return false;
  return ha.endsWith(`.${hb}`) || hb.endsWith(`.${ha}`);
}

/** Converts a hostname pattern like "*.example.com" or "example.com" into a matcher. */
export function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  if (p === '*') return true;
  if (p.startsWith('*.')) return h === p.slice(2) || h.endsWith(p.slice(1));
  return h === p;
}
