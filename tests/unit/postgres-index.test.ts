/**
 * PostgresSearchIndex against PGlite (PostgreSQL compiled to WASM, in-process) and, when
 * BASHIRWEB_TEST_POSTGRES_URL is set, against a real PostgreSQL server through the `pg` driver.
 */
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigurationError, EventBus, NetworkPolicy, PostgresSearchIndex, SearchService, describePostgresTarget, resolveConfig } from 'bashirweb';

const realUrl = process.env.BASHIRWEB_TEST_POSTGRES_URL;

const long = (topic: string, extra = '') =>
  `${topic} ${extra} `.repeat(3) +
  'This paragraph has enough words to exceed the near-duplicate threshold so that SimHash comparison is exercised during indexing of the document body. ';

interface Target {
  name: string;
  make: (table: string) => Promise<PostgresSearchIndex>;
  cleanup: () => Promise<void>;
}

const targets: Target[] = [];
let pglite: PGlite | null = null;
targets.push({
  name: 'PGlite',
  make: async (table) => {
    pglite ??= await PGlite.create();
    return new PostgresSearchIndex({ client: pglite, table });
  },
  cleanup: async () => {
    await pglite?.close();
  },
});
if (realUrl) {
  targets.push({
    name: 'PostgreSQL server (pg driver)',
    make: async (table) => new PostgresSearchIndex({ connectionString: realUrl, table }),
    cleanup: async () => undefined,
  });
}

describe.each(targets)('PostgresSearchIndex on $name', (target) => {
  let idx: PostgresSearchIndex;
  const table = `bw_test_${process.pid}_${Math.floor(Math.random() * 1e6)}`;

  beforeAll(async () => {
    idx = await target.make(table);
    await idx.upsert({
      url: 'https://energy.example/pumped-storage',
      title: 'Pumped storage hydropower',
      description: 'How reservoirs store grid energy',
      content: long('Pumped storage hydropower moves water between two reservoirs to store energy for the grid.'),
      language: 'en',
      publishedAt: '2024-05-01',
    });
    await idx.upsert({
      url: 'https://energy.example/batteries',
      title: 'Grid batteries',
      content: long('Lithium batteries respond quickly to grid frequency changes and store solar energy.'),
      language: 'en-GB',
    });
    await idx.upsert({
      url: 'https://blog.other.example/hydro',
      title: 'Hydro notes',
      content: long('Notes on hydropower dams, turbines and reservoirs in mountain valleys.'),
      language: 'fr',
    });
  });

  afterAll(async () => {
    // Drop the per-run table on the real server; PGlite is discarded.
    if (target.name !== 'PGlite') {
      const pg = (await import('pg' as string)) as { default: { Pool: new (c: object) => { query(s: string): Promise<unknown>; end(): Promise<void> } } };
      const pool = new pg.default.Pool({ connectionString: realUrl });
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.end();
    }
    await idx.close();
    await target.cleanup();
  });

  it('creates the schema and reports inserted / unchanged / updated', async () => {
    const again = await idx.upsert({
      url: 'https://energy.example/pumped-storage',
      title: 'Pumped storage hydropower',
      description: 'How reservoirs store grid energy',
      content: long('Pumped storage hydropower moves water between two reservoirs to store energy for the grid.'),
    });
    expect(again.status).toBe('unchanged');
    const changed = await idx.upsert({
      url: 'https://energy.example/batteries',
      title: 'Grid batteries (updated)',
      content: long('Batteries store solar energy.'),
    });
    expect(changed.status).toBe('updated');
    const fresh = await idx.upsert({ url: 'https://energy.example/new', title: 'Wind', content: 'Wind turbines.' });
    expect(fresh.status).toBe('inserted');
    expect((await idx.get('https://energy.example/new'))?.title).toBe('Wind');
  });

  it('ranks by weighted full-text relevance with stemming, title boost and snippets', async () => {
    const r = await idx.query('reservoir');
    expect(r.total).toBe(2);
    expect(r.hits.map((h) => h.doc.url)).toEqual(expect.arrayContaining(['https://energy.example/pumped-storage', 'https://blog.other.example/hydro']));
    for (const h of r.hits) {
      expect(h.score).toBeGreaterThan(0);
      expect(h.score).toBeLessThanOrEqual(1);
      expect(h.bm25).toBeGreaterThan(0);
      expect(h.snippet.toLowerCase()).toContain('reservoir');
    }
    // Title match outranks a body-only match.
    const t = await idx.query('hydropower');
    expect(t.hits[0]!.doc.url).toBe('https://energy.example/pumped-storage');
    // No invented dates: only the document that stated one has it.
    expect(t.hits.find((h) => h.doc.url.endsWith('/hydro'))?.doc.publishedAt).toBeNull();
  });

  it('supports prefix, phrases, exclusions, site:, language, dates and pagination', async () => {
    expect((await idx.query('hydrop')).total).toBe(2); // prefix on the last term
    expect((await idx.query('"two reservoirs"')).hits.map((h) => h.doc.url)).toEqual(['https://energy.example/pumped-storage']);
    expect((await idx.query('reservoirs -dams')).hits.map((h) => h.doc.url)).toEqual(['https://energy.example/pumped-storage']);
    expect((await idx.query('reservoirs site:other.example')).hits.map((h) => h.doc.domain)).toEqual(['blog.other.example']);
    expect((await idx.query('energy', { language: 'en' })).hits.every((h) => h.doc.language?.startsWith('en'))).toBe(true);
    expect((await idx.query('reservoirs', { publishedAfter: '2024-01-01' })).hits.map((h) => h.doc.url)).toEqual(['https://energy.example/pumped-storage']);
    const p1 = await idx.query('energy', { limit: 1 });
    const p2 = await idx.query('energy', { limit: 1, offset: 1 });
    expect(p1.total).toBeGreaterThanOrEqual(2);
    expect(p1.hits[0]!.doc.url).not.toBe(p2.hits[0]!.doc.url);
    expect((await idx.query('the and of')).total).toBe(0); // stop words only: no lexemes
    expect((await idx.query('   ')).total).toBe(0);
  });

  it('treats query syntax characters as text (no tsquery injection)', async () => {
    for (const q of ["reservoir' | 'x", 'energy & !grid', 'a:* | b', "'); DROP TABLE x; --", '(((', '<->']) {
      const r = await idx.query(q);
      expect(Array.isArray(r.hits)).toBe(true);
    }
    expect((await idx.stats()).documents).toBeGreaterThanOrEqual(4);
  });

  it('detects exact and near duplicates and hides them from results', async () => {
    const body = long('Seasonal storage in salt caverns keeps hydrogen for winter demand.');
    const a = await idx.upsert({ url: 'https://dup.example/a', title: 'Hydrogen caverns', content: body });
    const b = await idx.upsert({ url: 'https://mirror.example/a', title: 'Hydrogen caverns', content: body });
    expect(b).toMatchObject({ status: 'duplicate', duplicateOf: a.id });
    const near = await idx.upsert({ url: 'https://dup.example/a-copy', title: 'Hydrogen caverns', content: `${body} Updated.` });
    expect(near.status).toBe('duplicate');
    expect((await idx.query('caverns')).total).toBe(1);
    expect((await idx.query('caverns', { includeDuplicates: true })).total).toBe(3);
  });

  it('lists, removes and reports stats without credentials', async () => {
    const list = await idx.list({ domain: 'energy.example' });
    expect(list.length).toBeGreaterThanOrEqual(3);
    expect(await idx.remove('https://energy.example/new')).toBe(true);
    expect(await idx.remove('https://energy.example/new')).toBe(false);
    const stats = await idx.stats();
    expect(stats.backend).toBe('postgres');
    expect(stats.duplicates).toBe(2);
    expect(stats.topDomains[0]!.domain).toBe('dup.example');
    expect(stats.path).toContain(`#${table}`);
    expect(stats.path).not.toMatch(/:[^/@]+@/);
  });
});

describe('Postgres backend configuration', () => {
  it('requires a postgres:// URL and never prints the password', () => {
    expect(() => resolveConfig({ search: { indexBackend: 'postgres' } })).toThrow(/postgresUrl is required/);
    expect(() => resolveConfig({ search: { indexBackend: 'postgres', postgresUrl: 'mysql://x' } })).toThrow(ConfigurationError);
    expect(describePostgresTarget('postgres://bw:s3cret@db.internal:5433/search', 'docs')).toBe('postgres://db.internal:5433/search#docs');
    expect(() => new PostgresSearchIndex({ client: { query: async () => ({ rows: [] }) }, table: 'x; drop' })).toThrow(/table name/);
  });

  it('SearchService uses the Postgres backend from config', async () => {
    const pg = await PGlite.create();
    const config = resolveConfig({ search: { indexBackend: 'postgres', postgresUrl: 'postgres://unused@localhost/db', mode: 'local' } });
    const svc = new SearchService({
      config,
      policy: NetworkPolicy.permissive(),
      events: new EventBus(),
      directory: ':memory:',
      index: new PostgresSearchIndex({ client: pg, closeClient: () => pg.close() }),
    });
    await svc.indexHtml('<title>Kigali transit</title><main><p>Bus rapid transit corridors in Kigali.</p></main>', 'https://transit.example/kigali');
    const res = await svc.search('corridors', { mode: 'local' });
    expect(res.results.map((r) => [r.title, r.source])).toEqual([['Kigali transit', 'index']]);
    expect((await svc.stats()).backend).toBe('postgres');
    await svc.close();
  });
});
