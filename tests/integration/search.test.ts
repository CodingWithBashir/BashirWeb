import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SearchError, SecurityError } from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;

beforeAll(async () => {
  fx = await startFixtureServer();
  env = await createTestBw({ search: { sources: [{ type: 'searxng', name: 'fixture', url: `${fx.url}/searxng`, minInterval: 0 }] } });
});

afterAll(async () => {
  await env?.cleanup();
  await fx?.close();
});

describe('crawl → index → search (local fixture site)', () => {
  it('crawls respecting robots.txt, sitemaps, noindex and dedupe', async () => {
    const progress: number[] = [];
    env.bw.events.on('crawler:progress', (p) => progress.push(p.visited));
    const report = await env.bw.crawl({ seeds: [`${fx.url}/`], maxDepth: 2, maxPages: 50 });
    expect(report.status).toBe('completed');
    const byPath = new Map(report.pages.map((p) => [p.url.replace(fx.url, ''), p]));
    expect(byPath.get('/private/secret.html')?.outcome).toBe('skipped');
    expect(byPath.get('/private/secret.html')?.reason).toContain('robots');
    expect(byPath.get('/orphan.html')?.outcome).toBe('fetched'); // only reachable via sitemap
    expect(fx.requests.some((r) => r.path.startsWith('/private/'))).toBe(false);
    expect(fx.requests.find((r) => r.path === '/robots.txt')?.userAgent).toContain('BashirWebBot');
    expect(progress.length).toBeGreaterThan(0);
    const stats = await env.bw.index.stats();
    expect(stats.documents).toBeGreaterThanOrEqual(6);
    expect(stats.duplicates).toBe(1); // solar-copy.html
    expect(env.bw.index.crawlHistory(5)[0]?.status).toBe('completed');
  });

  it('searches the local index with honest labels, dates and pagination', async () => {
    const r = await env.bw.search('photovoltaic', { mode: 'local' });
    expect(r.results[0]?.title).toBe('How Solar Panels Convert Sunlight');
    expect(r.results[0]?.source).toBe('index');
    expect(r.results[0]?.publishedAt).toBe('2024-03-15T09:00:00.000Z');
    expect(r.results.every((x) => x.url !== `${fx.url}/articles/solar-copy.html`)).toBe(true);
    const wind = await env.bw.search('wind', { mode: 'local' });
    expect(wind.results.find((x) => x.url.endsWith('/articles/wind.html'))?.publishedAt).toBeNull();
    expect((await env.bw.search('tidal', { mode: 'local' })).results).toHaveLength(0); // noindex
    expect((await env.bw.search('nuclear', { mode: 'local' })).results).toHaveLength(0); // robots
    const phrase = await env.bw.search('"pumped storage"', { mode: 'local' });
    expect(phrase.results.map((x) => x.title)).toEqual(['Hydroelectric Dams Explained']);
    const p1 = await env.bw.search('electricity', { mode: 'local', limit: 1, page: 1, cache: false });
    const p2 = await env.bw.search('electricity', { mode: 'local', limit: 1, page: 2, cache: false });
    expect(p1.results[0]?.url).not.toBe(p2.results[0]?.url);
    expect(p1.total).toBeGreaterThanOrEqual(2);
  });

  it('merges local and source results in hybrid mode', async () => {
    const r = await env.bw.search('solar panels', { mode: 'hybrid', cache: false });
    const solar = r.results.find((x) => x.url.endsWith('/articles/solar.html'));
    expect(solar?.providers.sort()).toEqual(['local-index', 'searxng:fixture']);
    const external = r.results.find((x) => x.url === 'https://external.example/solar-guide');
    expect(external?.source).toBe('source');
    expect(external?.publishedAt).toBe('2023-11-02T00:00:00.000Z');
    expect(new Set(r.results.map((x) => x.url)).size).toBe(r.results.length);
  });

  it('verifies results live and labels them', async () => {
    const r = await env.bw.search('wind turbines', { mode: 'live', liveFetch: 2, cache: false });
    const live = r.results.find((x) => x.source === 'live');
    expect(live?.url).toBe(`${fx.url}/articles/wind.html`);
    expect(live?.fetchedAt).not.toBeNull();
  });

  it('caches responses and labels cached results', async () => {
    const a = await env.bw.search('geothermal', { mode: 'local' });
    const b = await env.bw.search('geothermal', { mode: 'local' });
    expect(a.cached).toBe(false);
    expect(b.cached).toBe(true);
    expect(b.results[0]?.source).toBe('cache');
    expect(b.results[0]?.origin).toBe('index');
  });

  it('fails clearly when a mode needs sources that are not configured', async () => {
    const other = await createTestBw();
    await expect(other.bw.search('x', { mode: 'sources' })).rejects.toBeInstanceOf(SearchError);
    await other.cleanup();
  });

  it('cancels a crawl', async () => {
    const job = env.bw.local.search.crawl({ seeds: [`${fx.url}/`], perDomainDelay: 300, index: false, useSitemaps: false });
    setTimeout(() => job.cancel(), 350);
    const report = await job.done;
    expect(report.status).toBe('cancelled');
    expect(report.fetched).toBeLessThan(8);
  });

  it('blocks SSRF targets, including via redirects', async () => {
    await expect(env.bw.index.addUrl('http://169.254.169.254/latest/meta-data/', { respectRobots: false })).rejects.toBeInstanceOf(SecurityError);
    await expect(env.bw.index.addUrl(`${fx.url}/redirect-external`, { respectRobots: false })).rejects.toBeInstanceOf(SecurityError);
  });

  it('reports policy blocks as SecurityError even when robots.txt is respected', async () => {
    // Regression: the robots.txt lookup used to swallow the block and surface "robots.txt error".
    await expect(env.bw.index.addUrl('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(SecurityError);
    const report = await env.bw.crawl({ seeds: ['http://169.254.169.254/'], maxPages: 2 });
    expect(report.status).toBe('completed');
    expect(report.blocked).toBe(1);
    expect(report.pages[0]).toMatchObject({ outcome: 'blocked' });
  });
});

describe('operator feature switches', () => {
  it('honours search.enabled, crawler.enabled and sessions.persist', async () => {
    const off = await createTestBw({ search: { enabled: false }, crawler: { enabled: false }, sessions: { persist: false } });
    try {
      await expect(off.bw.search('anything')).rejects.toThrow(/search\.enabled=false/);
      await expect(off.bw.crawl({ seeds: [`${fx.url}/`] })).rejects.toThrow(/crawler\.enabled=false/);
      await expect(off.bw.local.sessions.save('any')).rejects.toThrow(/sessions\.persist=false/);
      // Agent tools surface the same refusal as a structured error.
      const r = await off.bw.agent.call('web_search', { query: 'x' });
      expect(r.error?.code).toBe('CONFIGURATION');
    } finally {
      await off.cleanup();
    }
  });
});

describe('search highlighting, suggestions and history', () => {
  it('adds <mark> highlights to result titles and snippets', async () => {
    const r = await env.bw.search('solar', { mode: 'local', cache: false });
    const top = r.results[0];
    expect(top?.highlights?.title).toContain('<mark>');
    expect(top?.highlights?.title.toLowerCase()).toContain('solar');
    // The raw title is untouched; only the highlight copy is marked up.
    expect(top?.title).not.toContain('<mark>');
  });

  it('records searches in history and returns recent history', async () => {
    await env.bw.search('wind energy', { mode: 'local', cache: false });
    await env.bw.search('solar panels', { mode: 'local', cache: false });
    const hist = await env.bw.searchHistory(10);
    expect(hist.length).toBeGreaterThanOrEqual(2);
    const queries = hist.map((h) => h.query);
    expect(queries).toContain('wind energy');
    expect(queries).toContain('solar panels');
    // Most recent first.
    expect(queries[0]).toBe('solar panels');
    expect(hist[0]).toMatchObject({ mode: 'local', resultCount: expect.any(Number) });
    expect(typeof hist[0]?.createdAt).toBe('string');
  });

  it('suggests queries from history, filtered by prefix', async () => {
    await env.bw.search('photovoltaic efficiency', { mode: 'local', cache: false });
    await env.bw.search('hydroelectric power', { mode: 'local', cache: false });
    const all = await env.bw.suggest('');
    expect(all.length).toBeGreaterThanOrEqual(2);
    expect(all).toContain('photovoltaic efficiency');
    expect(all).toContain('hydroelectric power');
    const filtered = await env.bw.suggest('photo');
    expect(filtered).toContain('photovoltaic efficiency');
    expect(filtered).not.toContain('hydroelectric power');
    const none = await env.bw.suggest('zzzznotaquery');
    expect(none).toEqual([]);
  });
});
