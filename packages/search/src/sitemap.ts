import { load } from 'cheerio';
import type { SafeFetcher } from './fetcher.js';

export interface SitemapEntry {
  url: string;
  lastModified: string | null;
  changeFrequency: string | null;
  priority: number | null;
}

export interface ParsedSitemap {
  type: 'urlset' | 'sitemapindex' | 'text' | 'unknown';
  entries: SitemapEntry[];
  sitemaps: string[];
}

/** Parses sitemap XML (urlset or sitemapindex) or plain-text sitemaps. */
export function parseSitemap(body: string): ParsedSitemap {
  const trimmed = body.trim();
  if (!trimmed.startsWith('<')) {
    const entries = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^https?:\/\//.test(l))
      .map((url) => ({ url, lastModified: null, changeFrequency: null, priority: null }));
    return { type: entries.length ? 'text' : 'unknown', entries, sitemaps: [] };
  }
  const $ = load(trimmed, { xml: true });
  if ($('sitemapindex').length) {
    const sitemaps = $('sitemapindex > sitemap > loc')
      .map((_, el) => $(el).text().trim())
      .get()
      .filter(Boolean);
    return { type: 'sitemapindex', entries: [], sitemaps };
  }
  if ($('urlset').length) {
    const entries: SitemapEntry[] = [];
    $('urlset > url').each((_, el) => {
      const loc = $(el).children('loc').first().text().trim();
      if (!loc) return;
      const priority = Number($(el).children('priority').first().text());
      entries.push({
        url: loc,
        lastModified: $(el).children('lastmod').first().text().trim() || null,
        changeFrequency: $(el).children('changefreq').first().text().trim() || null,
        priority: Number.isFinite(priority) && $(el).children('priority').length ? priority : null,
      });
    });
    return { type: 'urlset', entries, sitemaps: [] };
  }
  return { type: 'unknown', entries: [], sitemaps: [] };
}

/** Discovers sitemap URLs recursively (index → sitemaps), bounded by `maxSitemaps` and `maxUrls`. */
export async function discoverSitemapUrls(
  fetcher: SafeFetcher,
  sitemapUrls: string[],
  options: { maxSitemaps?: number; maxUrls?: number; signal?: AbortSignal } = {},
): Promise<SitemapEntry[]> {
  const maxSitemaps = options.maxSitemaps ?? 20;
  const maxUrls = options.maxUrls ?? 10_000;
  const queue = [...new Set(sitemapUrls)];
  const seen = new Set<string>();
  const out: SitemapEntry[] = [];
  while (queue.length && seen.size < maxSitemaps && out.length < maxUrls) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    try {
      const res = await fetcher.fetch(url, {
        accept: 'application/xml,text/xml,text/plain,*/*',
        maxBytes: 20 * 1024 * 1024,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (res.status >= 400) continue;
      const parsed = parseSitemap(res.body);
      for (const s of parsed.sitemaps) if (!seen.has(s)) queue.push(s);
      for (const e of parsed.entries) {
        if (out.length >= maxUrls) break;
        out.push(e);
      }
    } catch {
      // Unreachable sitemaps are skipped; they are an optimisation, not a requirement.
    }
  }
  return out;
}
