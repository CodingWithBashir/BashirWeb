import { load, type Cheerio, type CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { ExtractionError, getDomain } from '@dream_engine/core';
import { nodeToMarkdown } from './markdown.js';
import type {
  ExtractedDocument,
  ExtractedHeading,
  ExtractedImage,
  ExtractedLink,
  ExtractedList,
  ExtractedTable,
  ExtractOptions,
  PageMetadata,
} from './types.js';

const NOISE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe',
  'object',
  'embed',
  '[hidden]',
  '[aria-hidden="true"]',
  '[style*="display:none"]',
  '[style*="display: none"]',
];
const BOILERPLATE_SELECTORS = [
  'nav',
  'header',
  'footer',
  'aside',
  'form',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '.cookie',
  '#cookie-banner',
  '.advert',
  '.ads',
  '.sidebar',
];

export function collapse(text: string): string {
  return text.replace(/[\s\u00a0]+/g, ' ').trim();
}

function resolveUrl(href: string | undefined, base: string | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('javascript:') || (trimmed.startsWith('data:') && trimmed.length > 2048)) return null;
  try {
    return base ? new URL(trimmed, base).toString() : new URL(trimmed).toString();
  } catch {
    return base ? null : trimmed;
  }
}

function toIsoDate(value: string | undefined | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const t = Date.parse(trimmed);
  return Number.isNaN(t) ? trimmed : new Date(t).toISOString();
}

function parseIntAttr(v: string | undefined): number | null {
  if (!v) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

/** Parses JSON-LD script blocks, flattening @graph arrays. Invalid blocks are skipped. */
export function extractJsonLd($: CheerioAPI): unknown[] {
  const out: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item && typeof item === 'object' && Array.isArray((item as { '@graph'?: unknown[] })['@graph'])) {
          out.push(...(item as { '@graph': unknown[] })['@graph']);
        } else out.push(item);
      }
    } catch {
      // Malformed JSON-LD is common on the web; skip the block rather than failing the extraction.
    }
  });
  return out;
}

function jsonLdField(items: unknown[], keys: string[]): string | null {
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    for (const key of keys) {
      const v = rec[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (v && typeof v === 'object') {
        const name = Array.isArray(v) ? (v[0] as Record<string, unknown> | undefined)?.name : (v as Record<string, unknown>).name;
        if (typeof name === 'string' && name.trim()) return name.trim();
      }
    }
  }
  return null;
}

/** Extracts page-level metadata: title, description, canonical, Open Graph, Twitter cards, dates and feeds. */
export function extractMetadata($: CheerioAPI, url?: string, jsonLd: unknown[] = extractJsonLd($)): PageMetadata {
  const meta: Record<string, string> = {};
  const openGraph: Record<string, string> = {};
  const twitter: Record<string, string> = {};
  $('meta').each((_, el) => {
    const key = ($(el).attr('property') ?? $(el).attr('name') ?? $(el).attr('itemprop') ?? $(el).attr('http-equiv'))?.trim().toLowerCase();
    const content = $(el).attr('content');
    if (!key || content === undefined) return;
    const value = collapse(content);
    if (key.startsWith('og:')) openGraph[key.slice(3)] ??= value;
    else if (key.startsWith('twitter:')) twitter[key.slice(8)] ??= value;
    meta[key] ??= value;
  });
  const title = collapse($('title').first().text()) || openGraph.title || twitter.title || collapse($('h1').first().text()) || '';
  const canonical = resolveUrl($('link[rel="canonical"]').attr('href'), url) ?? (openGraph.url ? resolveUrl(openGraph.url, url) : null);
  const iconHref = $('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]').first().attr('href');
  const feeds: PageMetadata['feeds'] = [];
  $('link[rel="alternate"][type*="rss"], link[rel="alternate"][type*="atom"], link[rel="alternate"][type*="feed+json"]').each((_, el) => {
    const href = resolveUrl($(el).attr('href'), url);
    if (href) feeds.push({ type: $(el).attr('type') ?? 'unknown', url: href, title: $(el).attr('title') ?? null });
  });
  const published =
    meta['article:published_time'] ??
    meta['datepublished'] ??
    meta['date'] ??
    meta['dc.date'] ??
    meta['dc.date.issued'] ??
    jsonLdField(jsonLd, ['datePublished']) ??
    $('time[datetime][itemprop="datePublished"], article time[datetime]').first().attr('datetime') ??
    null;
  const modified = meta['article:modified_time'] ?? meta['og:updated_time'] ?? jsonLdField(jsonLd, ['dateModified']) ?? null;
  const author =
    meta.author ??
    meta['article:author'] ??
    jsonLdField(jsonLd, ['author', 'creator']) ??
    (collapse($('[rel="author"], [itemprop="author"]').first().text()) || null);
  return {
    title,
    description: meta.description ?? openGraph.description ?? twitter.description ?? null,
    canonicalUrl: canonical,
    language: $('html').attr('lang')?.trim() || meta['content-language'] || openGraph.locale || null,
    author,
    publishedAt: toIsoDate(published),
    modifiedAt: toIsoDate(modified),
    keywords: (meta.keywords ?? '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean),
    robots: meta.robots ?? null,
    favicon: resolveUrl(iconHref, url),
    siteName: openGraph.site_name ?? jsonLdField(jsonLd, ['publisher']) ?? null,
    openGraph,
    twitter,
    meta,
    feeds,
  };
}

export function extractLinks($: CheerioAPI, root: Cheerio<AnyNode>, url?: string, max = 500): ExtractedLink[] {
  const seen = new Set<string>();
  const out: ExtractedLink[] = [];
  const baseHost = url ? getDomain(url) : '';
  root.find('a[href]').each((_, el) => {
    if (out.length >= max) return false;
    const href = resolveUrl($(el).attr('href'), url);
    if (!href || seen.has(href)) return undefined;
    if (!/^(https?:|mailto:|tel:)/i.test(href)) return undefined;
    seen.add(href);
    const rel = $(el).attr('rel') ?? null;
    out.push({
      url: href,
      text: collapse($(el).text()) || $(el).attr('aria-label') || $(el).attr('title') || '',
      rel,
      internal: baseHost !== '' && getDomain(href) === baseHost,
      nofollow: rel?.split(/\s+/).includes('nofollow') ?? false,
    });
    return undefined;
  });
  return out;
}

export function extractImages($: CheerioAPI, root: Cheerio<AnyNode>, url?: string, max = 500): ExtractedImage[] {
  const out: ExtractedImage[] = [];
  const seen = new Set<string>();
  root.find('img').each((_, el) => {
    if (out.length >= max) return false;
    const $el = $(el);
    const src = resolveUrl($el.attr('src') ?? $el.attr('data-src') ?? $el.attr('data-lazy-src'), url);
    if (!src || seen.has(src)) return undefined;
    seen.add(src);
    out.push({
      src,
      alt: $el.attr('alt') ?? null,
      title: $el.attr('title') ?? null,
      width: parseIntAttr($el.attr('width')),
      height: parseIntAttr($el.attr('height')),
      srcset: $el.attr('srcset') ?? null,
      loading: $el.attr('loading') ?? null,
    });
    return undefined;
  });
  return out;
}

export function extractHeadings($: CheerioAPI, root: Cheerio<AnyNode>): ExtractedHeading[] {
  const out: ExtractedHeading[] = [];
  root.find('h1, h2, h3, h4, h5, h6').each((_, el) => {
    const text = collapse($(el).text());
    if (text) out.push({ level: Number((el as Element).tagName.slice(1)), text, id: $(el).attr('id') ?? null });
  });
  return out;
}

export function extractTables($: CheerioAPI, root: Cheerio<AnyNode>): ExtractedTable[] {
  const out: ExtractedTable[] = [];
  root.find('table').each((_, table) => {
    const $t = $(table);
    let headers = $t
      .find('thead tr')
      .first()
      .find('th, td')
      .map((__, c) => collapse($(c).text()))
      .get();
    const rows: string[][] = [];
    $t.find('tr').each((i, tr) => {
      if ($(tr).parent().is('thead')) return;
      const cells = $(tr)
        .children('th, td')
        .map((__, c) => collapse($(c).text()))
        .get();
      if (!cells.length) return;
      if (!headers.length && i === 0 && $(tr).children('th').length === cells.length) headers = cells;
      else rows.push(cells);
    });
    out.push({ caption: collapse($t.find('caption').first().text()) || null, headers, rows });
  });
  return out;
}

export function extractLists($: CheerioAPI, root: Cheerio<AnyNode>): ExtractedList[] {
  const out: ExtractedList[] = [];
  root.find('ul, ol').each((_, list) => {
    if ($(list).parents('ul, ol').length) return; // only top-level lists
    const items = $(list)
      .children('li')
      .map((__, li) => {
        const clone = $(li).clone();
        clone.find('ul, ol').remove();
        return collapse(clone.text());
      })
      .get()
      .filter(Boolean);
    if (items.length) out.push({ ordered: (list as Element).tagName === 'ol', items });
  });
  return out;
}

function linkDensity($: CheerioAPI, el: Cheerio<AnyNode>): number {
  const total = collapse(el.text()).length || 1;
  const linkText = collapse(el.find('a').text()).length;
  return linkText / total;
}

/**
 * Locates the main content block. Semantic containers are preferred; otherwise candidate blocks are
 * scored by paragraph text length, comma count and link density (a simplified Readability heuristic).
 */
export function findMainContent($: CheerioAPI): { root: Cheerio<AnyNode>; strategy: ExtractedDocument['contentStrategy'] } {
  const bodyLen = collapse($('body').text()).length;
  const pick = (selector: string): Cheerio<AnyNode> | null => {
    let best: Cheerio<AnyNode> | null = null;
    let bestLen = 0;
    $(selector).each((_, el) => {
      const len = collapse($(el).text()).length;
      if (len > bestLen) {
        best = $(el);
        bestLen = len;
      }
    });
    // Long enough on its own, or (for short pages) holding most of the page's text.
    return best && (bestLen >= 80 || (bestLen > 0 && bestLen >= bodyLen * 0.5)) ? best : null;
  };
  const article = pick('article');
  if (article) return { root: article, strategy: 'article' };
  const main = pick('main');
  if (main) return { root: main, strategy: 'main' };
  const roleMain = pick('[role="main"]');
  if (roleMain) return { root: roleMain, strategy: 'role-main' };

  const scores = new Map<AnyNode, number>();
  $('p, pre, td, blockquote').each((_, el) => {
    const text = collapse($(el).text());
    if (text.length < 25) return;
    const score = 1 + text.split(',').length + Math.min(3, Math.floor(text.length / 100));
    const parent = el.parent;
    if (parent) scores.set(parent, (scores.get(parent) ?? 0) + score);
    const grand = parent?.parent;
    if (grand) scores.set(grand, (scores.get(grand) ?? 0) + score / 2);
  });
  let bestNode: AnyNode | null = null;
  let bestScore = 0;
  for (const [node, raw] of scores) {
    const tag = (node as Element).tagName;
    if (!tag || tag === 'html') continue;
    const score = raw * (1 - linkDensity($, $(node)));
    if (score > bestScore) {
      bestScore = score;
      bestNode = node;
    }
  }
  if (bestNode && bestScore >= 5) return { root: $(bestNode), strategy: 'scored' };
  return { root: $('body').length ? $('body') : $.root(), strategy: 'body' };
}

/** Removes scripts, event handlers and dangerous URLs from an HTML fragment. */
function sanitizeFragment($: CheerioAPI, root: Cheerio<AnyNode>): string {
  const clone = root.clone();
  clone.find(NOISE_SELECTORS.join(',')).remove();
  clone.find('*').each((_, el) => {
    const element = el as Element;
    for (const name of Object.keys(element.attribs ?? {})) {
      const value = element.attribs[name] ?? '';
      if (name.startsWith('on') || ((name === 'href' || name === 'src' || name === 'action') && /^\s*javascript:/i.test(value))) {
        $(el).removeAttr(name);
      }
    }
  });
  return ($.html(clone) ?? '').trim();
}

/** Plain-text rendering that keeps block boundaries as newlines. */
export function toPlainText($: CheerioAPI, root: Cheerio<AnyNode>): string {
  const blocks = new Set([
    'p',
    'div',
    'section',
    'article',
    'main',
    'li',
    'tr',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'pre',
    'blockquote',
    'br',
    'hr',
    'table',
    'ul',
    'ol',
    'dl',
    'dt',
    'dd',
    'figcaption',
    'header',
    'footer',
  ]);
  const parts: string[] = [];
  const walk = (node: AnyNode): void => {
    if (node.type === 'text') {
      parts.push((node as unknown as { data: string }).data);
      return;
    }
    if (node.type !== 'tag') return;
    const el = node as Element;
    if (['script', 'style', 'noscript', 'template'].includes(el.tagName)) return;
    const isBlock = blocks.has(el.tagName);
    if (isBlock) parts.push('\n');
    if (el.tagName === 'td' || el.tagName === 'th') parts.push(' ');
    for (const child of el.children) walk(child);
    if (isBlock) parts.push('\n');
  };
  root.each((_, el) => walk(el));
  return parts
    .join('')
    .split('\n')
    .map((l) => collapse(l))
    .filter(Boolean)
    .join('\n');
}

/** Loads HTML into a cheerio document. */
export function parseHtml(html: string): CheerioAPI {
  if (typeof html !== 'string') throw new ExtractionError('HTML input must be a string');
  return load(html);
}

/** Extracts a complete structured document from HTML. */
export function extractDocument(html: string, options: ExtractOptions = {}): ExtractedDocument {
  const $ = parseHtml(html);
  const url = options.url;
  const max = options.maxItems ?? 500;
  const jsonLd = extractJsonLd($);
  const metadata = extractMetadata($, url, jsonLd);
  $(NOISE_SELECTORS.join(',')).remove();

  let root: Cheerio<AnyNode>;
  let strategy: ExtractedDocument['contentStrategy'];
  if (options.selector) {
    root = $(options.selector);
    if (!root.length) throw new ExtractionError(`No element matches selector "${options.selector}"`, { details: { selector: options.selector } });
    strategy = 'body';
  } else if (options.mainContent === false) {
    root = $('body').length ? $('body') : $.root();
    strategy = 'body';
  } else {
    ({ root, strategy } = findMainContent($));
  }

  // Page-wide collections use the whole body; textual content uses the cleaned main root.
  const body = $('body').length ? $('body') : $.root();
  const links = extractLinks($, body, url, max);
  const images = extractImages($, options.mainContent === false ? body : root, url, max);

  const content = root.clone();
  if (strategy === 'scored' || strategy === 'body') content.find(BOILERPLATE_SELECTORS.join(',')).remove();
  const paragraphs = content
    .find('p')
    .map((_, p) => collapse($(p).text()))
    .get()
    .filter((p) => p.length > 0);
  const text = toPlainText($, content);
  const markdown = content
    .toArray()
    .map((n) => nodeToMarkdown(n, { baseUrl: url }))
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    url: url ?? null,
    title: metadata.title,
    metadata,
    text,
    markdown,
    html: sanitizeFragment($, content),
    headings: extractHeadings($, content),
    paragraphs,
    lists: extractLists($, content),
    tables: extractTables($, content),
    links,
    images,
    structuredData: jsonLd,
    wordCount: text ? text.split(/\s+/).filter(Boolean).length : 0,
    contentStrategy: strategy,
  };
}
