import { describe, expect, it } from 'vitest';
import {
  SearxngSource,
  SqliteSearchIndex,
  crawlDelayFor,
  highlightText,
  isPathAllowed,
  parseQuery,
  parseRobotsTxt,
  parseSitemap,
  resultKey,
  toFtsQuery,
} from '@dream_engine/search';

describe('robots.txt (RFC 9309)', () => {
  const robots = parseRobotsTxt(`
User-agent: *
Disallow: /private/
Allow: /private/public-page
Disallow: /*.pdf$
Crawl-delay: 2

User-agent: BashirWebBot
Disallow: /no-bots

Sitemap: https://example.com/sitemap.xml`);
  it('applies the most specific matching group and longest rule', () => {
    expect(isPathAllowed(robots, 'SomeBot', '/private/x')).toBe(false);
    expect(isPathAllowed(robots, 'SomeBot', '/private/public-page')).toBe(true);
    expect(isPathAllowed(robots, 'SomeBot', '/docs/file.pdf')).toBe(false);
    expect(isPathAllowed(robots, 'SomeBot', '/docs/file.pdf?x=1')).toBe(true);
    expect(isPathAllowed(robots, 'BashirWebBot/0.1', '/no-bots')).toBe(false);
    expect(isPathAllowed(robots, 'BashirWebBot/0.1', '/private/x')).toBe(true);
    expect(crawlDelayFor(robots, 'SomeBot')).toBe(2);
    expect(robots.sitemaps).toEqual(['https://example.com/sitemap.xml']);
  });
});

describe('sitemaps', () => {
  it('parses urlsets, indexes and text sitemaps', () => {
    const u = parseSitemap('<?xml version="1.0"?><urlset><url><loc>https://a.com/1</loc><lastmod>2024-01-01</lastmod><priority>0.8</priority></url></urlset>');
    expect(u.type).toBe('urlset');
    expect(u.entries[0]).toMatchObject({ url: 'https://a.com/1', priority: 0.8 });
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>').sitemaps).toEqual(['https://a.com/s1.xml']);
    expect(parseSitemap('https://a.com/x\nhttps://a.com/y\nnot-a-url').entries.map((e) => e.url)).toEqual(['https://a.com/x', 'https://a.com/y']);
  });
});

describe('query parsing', () => {
  it('supports phrases, exclusions and site filters with safe FTS output', () => {
    const q = parseQuery('solar "pumped storage" -nuclear site:example.com');
    expect(q).toMatchObject({ terms: ['solar'], phrases: ['pumped storage'], excluded: ['nuclear'], sites: ['example.com'] });
    const fts = toFtsQuery(q);
    expect(fts).toContain('"pumped storage"');
    expect(fts).toContain('NOT');
    expect(toFtsQuery(parseQuery('a" OR 1=1 --'))).not.toMatch(/(^|\s)OR(\s|$)/);
  });
});

describe('highlightText', () => {
  it('wraps whole-word occurrences case-insensitively and escapes HTML', () => {
    expect(highlightText('Solar panels convert sunlight', ['solar'])).toBe('<mark>Solar</mark> panels convert sunlight');
    expect(highlightText('Sunlight and solar energy', ['solar'])).toBe('Sunlight and <mark>solar</mark> energy');
    expect(highlightText('A solarpanel is not solar', ['solar'])).toBe('A solarpanel is not <mark>solar</mark>');
    expect(highlightText('2 solar panels', ['2'])).toBe('<mark>2</mark> solar panels');
    expect(highlightText('<script>solar</script>', ['solar'])).toBe('&lt;script&gt;<mark>solar</mark>&lt;/script&gt;');
  });

  it('returns escaped text when no terms are given or none match', () => {
    expect(highlightText('plain text', [])).toBe('plain text');
    expect(highlightText('no match here', ['zzz'])).toBe('no match here');
    expect(highlightText('a & b < c', ['zzz'])).toBe('a &amp; b &lt; c');
  });

  it('handles multiple terms and partial-word boundaries', () => {
    expect(highlightText('wind and solar energy', ['wind', 'solar'])).toBe('<mark>wind</mark> and <mark>solar</mark> energy');
    expect(highlightText('windy solar', ['wind'])).toBe('windy solar');
  });
});

describe('SQLite FTS5 index', () => {
  it('indexes, dedupes and ranks documents', async () => {
    const idx = new SqliteSearchIndex(':memory:');
    const body = 'Wind turbines convert the kinetic energy of moving air into electricity using rotor blades and generators.';
    expect((await idx.upsert({ url: 'https://a.com/wind', title: 'Wind power', content: body })).status).toBe('inserted');
    expect((await idx.upsert({ url: 'https://a.com/wind', title: 'Wind power', content: body })).status).toBe('unchanged');
    expect((await idx.upsert({ url: 'https://b.com/copy', title: 'Copy', content: body })).status).toBe('duplicate');
    await idx.upsert({ url: 'https://a.com/solar', title: 'Solar power', content: 'Photovoltaic panels turn sunlight into electricity.' });
    const r = await idx.query('wind electricity');
    expect(r.hits[0]?.doc.url).toBe('https://a.com/wind');
    expect(r.hits.some((h) => h.doc.url === 'https://b.com/copy')).toBe(false);
    expect((await idx.query('electricity site:a.com')).hits.every((h) => h.doc.domain === 'a.com')).toBe(true);
    expect((await idx.query('electricity -wind')).hits.map((h) => h.doc.url)).toEqual(['https://a.com/solar']);
    expect(await idx.remove('https://a.com/solar')).toBe(true);
    expect((await idx.stats()).documents).toBe(2);
    await idx.close();
  });
});

describe('SearXNG adapter', () => {
  it('parses JSON responses without inventing scores or dates', () => {
    const r = SearxngSource.parse(
      JSON.stringify({
        number_of_results: 0,
        results: [
          { url: 'https://x.com/a', title: 'A', content: 'snippet', engines: ['e1'] },
          { url: 'javascript:alert(1)', title: 'bad' },
          { url: 'https://x.com/b', title: 'B', score: 1.5, publishedDate: '2024-02-03T00:00:00' },
        ],
      }),
    );
    expect(r.results.map((x) => x.url)).toEqual(['https://x.com/a', 'https://x.com/b']);
    expect(r.results[0]).toMatchObject({ score: null, publishedAt: null, engines: ['e1'] });
    expect(r.results[1]?.score).toBe(1.5);
    expect(r.total).toBeNull();
    expect(() => SearxngSource.parse('<html>')).toThrow(/json/i);
  });
  it('dedupes result URLs across schemes and www', () => {
    expect(resultKey('https://www.example.com/a/?utm_source=x')).toBe(resultKey('http://example.com/a'));
  });
});
