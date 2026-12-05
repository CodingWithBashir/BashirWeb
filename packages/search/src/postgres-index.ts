import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ConfigurationError, SearchError, fnv1a64, getDomain, hammingDistance, normalizeText, normalizeUrl, simhash } from '@dream_engine/core';
import {
  makeSnippet,
  parseQuery,
  rerankHits,
  rowToDoc,
  urlTerms,
  type DocRow,
  type IndexDocumentInput,
  type IndexHit,
  type IndexQueryOptions,
  type IndexQueryResult,
  type IndexResult,
  type IndexStats,
  type IndexedDocument,
  type ParsedQuery,
  type SearchIndexBackend,
} from './index-store.js';

/**
 * The part of a Postgres client the index needs. `pg.Pool`, `pg.Client` and PGlite all satisfy it.
 * Parameters use `$1, $2, ...` placeholders.
 */
export interface PostgresQueryable {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface PostgresSearchIndexOptions {
  /** Connection string (`postgres://user:pass@host:5432/db`). Requires the `pg` package to be installed. */
  connectionString?: string;
  /** An existing client or pool. The index never closes a client it did not create unless `closeClient` is set. */
  client?: PostgresQueryable;
  /** Called by `close()` for a provided `client` (e.g. `() => pool.end()`). */
  closeClient?: () => Promise<void>;
  /** Table name (letters, digits and underscores; optionally `schema.table`). Default `bashirweb_documents`. */
  table?: string;
  /** Text-search configuration used for stemming. Default `english`. */
  textSearchConfig?: string;
  /** Maximum pool size when created from `connectionString`. Default 5. */
  maxConnections?: number;
}

const IDENT = /^[a-z_][a-z0-9_]{0,62}(\.[a-z_][a-z0-9_]{0,62})?$/;
const TS_CONFIG = /^[a-z_][a-z0-9_]{0,62}$/;

/** Postgres target without credentials, for stats and error messages. */
export function describePostgresTarget(connectionString: string | undefined, table: string): string {
  if (!connectionString) return `postgres (custom client)#${table}`;
  try {
    const u = new URL(connectionString);
    return `postgres://${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname}#${table}`;
  } catch {
    return `postgres (unparseable connection string)#${table}`;
  }
}

/** Loads the optional `pg` driver from this package or the application (cwd). */
async function loadPg(): Promise<{ Pool: new (config: Record<string, unknown>) => PostgresQueryable & { end(): Promise<void> } }> {
  const specifier = 'pg';
  let mod: unknown;
  try {
    mod = await import(specifier);
  } catch {
    try {
      mod = createRequire(join(process.cwd(), 'package.json'))(specifier);
    } catch {
      throw new ConfigurationError('search.indexBackend "postgres" needs the "pg" package. Install it next to bashirweb: npm install pg');
    }
  }
  const m = mod as { Pool?: unknown; default?: { Pool?: unknown } };
  const Pool = (m.Pool ?? m.default?.Pool) as (new (config: Record<string, unknown>) => PostgresQueryable & { end(): Promise<void> }) | undefined;
  if (!Pool) throw new ConfigurationError('The installed "pg" package does not export Pool');
  return { Pool };
}

interface RankedRow extends DocRow {
  rank: number;
}

/**
 * Full-text index on PostgreSQL (`tsvector` + GIN, weighted fields, stemming), with the same
 * dedupe (content hash and SimHash), query syntax and ranking pipeline as the SQLite backend.
 *
 * The table and index are created on first use. Only standard PostgreSQL 12+ features are used (no extensions).
 */
export class PostgresSearchIndex implements SearchIndexBackend {
  readonly kind = 'postgres';
  readonly table: string;
  private readonly tsConfig: string;
  private client: PostgresQueryable | null;
  private closeFn: (() => Promise<void>) | null;
  private ready: Promise<void> | null = null;
  private closed = false;
  private readonly target: string;

  constructor(private readonly options: PostgresSearchIndexOptions) {
    if (!options.client && !options.connectionString)
      throw new ConfigurationError('PostgresSearchIndex needs a connectionString (search.postgresUrl) or a client');
    const table = (options.table ?? 'bashirweb_documents').toLowerCase();
    if (!IDENT.test(table)) throw new ConfigurationError(`Invalid Postgres table name: ${table}`);
    const tsConfig = (options.textSearchConfig ?? 'english').toLowerCase();
    if (!TS_CONFIG.test(tsConfig)) throw new ConfigurationError(`Invalid text search configuration: ${tsConfig}`);
    this.table = table;
    this.tsConfig = tsConfig;
    this.client = options.client ?? null;
    this.closeFn = options.client ? (options.closeClient ?? null) : null;
    this.target = describePostgresTarget(options.connectionString, table);
  }

  private get indexPrefix(): string {
    return this.table.replace('.', '_');
  }

  private async db(): Promise<PostgresQueryable> {
    if (this.closed) throw new SearchError('The Postgres index is closed');
    this.ready ??= this.init().catch((error: unknown) => {
      this.ready = null;
      throw error;
    });
    await this.ready;
    return this.client!;
  }

  private async init(): Promise<void> {
    if (!this.client) {
      const { Pool } = await loadPg();
      const pool = new Pool({ connectionString: this.options.connectionString, max: this.options.maxConnections ?? 5 });
      this.client = pool;
      this.closeFn = () => pool.end();
    }
    const cfg = `'${this.tsConfig}'::regconfig`;
    try {
      await this.client.query(`
        CREATE TABLE IF NOT EXISTS ${this.table} (
          id BIGSERIAL PRIMARY KEY,
          url TEXT NOT NULL UNIQUE,
          canonical_url TEXT,
          domain TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          content TEXT NOT NULL,
          url_terms TEXT NOT NULL DEFAULT '',
          language TEXT,
          published_at TEXT,
          author TEXT,
          fetched_at TEXT NOT NULL,
          indexed_at TEXT NOT NULL,
          source TEXT NOT NULL,
          word_count INTEGER NOT NULL,
          content_hash TEXT NOT NULL,
          simhash TEXT NOT NULL,
          duplicate_of BIGINT REFERENCES ${this.table}(id) ON DELETE SET NULL,
          metadata TEXT NOT NULL DEFAULT '{}',
          fts tsvector GENERATED ALWAYS AS (
            setweight(to_tsvector(${cfg}, title), 'A') ||
            setweight(to_tsvector(${cfg}, coalesce(description, '')), 'B') ||
            setweight(to_tsvector(${cfg}, url_terms), 'C') ||
            setweight(to_tsvector(${cfg}, content), 'D')
          ) STORED
        )`);
      await this.client.query(`CREATE INDEX IF NOT EXISTS ${this.indexPrefix}_fts ON ${this.table} USING GIN (fts)`);
      await this.client.query(`CREATE INDEX IF NOT EXISTS ${this.indexPrefix}_domain ON ${this.table} (domain)`);
      await this.client.query(`CREATE INDEX IF NOT EXISTS ${this.indexPrefix}_hash ON ${this.table} (content_hash)`);
    } catch (error) {
      throw new SearchError(`Could not prepare the Postgres index at ${this.target}: ${(error as Error).message}`, { cause: error });
    }
  }

  private async run<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const db = await this.db();
    try {
      return (await db.query(sql, params)).rows as T[];
    } catch (error) {
      throw new SearchError(`Postgres index query failed: ${(error as Error).message}`, { cause: error, details: { target: this.target } });
    }
  }

  async upsert(input: IndexDocumentInput): Promise<IndexResult> {
    const url = normalizeUrl(input.url);
    const content = input.content.replace(/\s+/g, ' ').trim();
    if (!content && !input.title) throw new SearchError('Cannot index an empty document', { details: { url } });
    const hash = fnv1a64(normalizeText(content));
    const sh = simhash(`${input.title} ${content}`);
    const domain = getDomain(url);
    const now = new Date().toISOString();
    const t = this.table;
    const [existing] = await this.run<{ id: string; content_hash: string; title: string; description: string | null }>(
      `SELECT id, content_hash, title, description FROM ${t} WHERE url = $1`,
      [url],
    );
    if (existing && existing.content_hash === hash && existing.title === input.title && (existing.description ?? null) === (input.description ?? null)) {
      await this.run(`UPDATE ${t} SET fetched_at = $1 WHERE id = $2`, [input.fetchedAt ?? now, existing.id]);
      return { id: Number(existing.id), status: 'unchanged', duplicateOf: null };
    }
    let duplicateOf: number | null = null;
    const [exact] = await this.run<{ id: string }>(`SELECT id FROM ${t} WHERE content_hash = $1 AND url <> $2 AND duplicate_of IS NULL ORDER BY id LIMIT 1`, [
      hash,
      url,
    ]);
    if (exact) duplicateOf = Number(exact.id);
    else if (content.length > 200) {
      const sameDomain = await this.run<{ id: string; simhash: string }>(
        `SELECT id, simhash FROM ${t} WHERE domain = $1 AND url <> $2 AND duplicate_of IS NULL ORDER BY id LIMIT 2000`,
        [domain, url],
      );
      for (const row of sameDomain) {
        if (hammingDistance(BigInt(`0x${row.simhash}`), sh) <= 3) {
          duplicateOf = Number(row.id);
          break;
        }
      }
    }
    const values = [
      url,
      input.canonicalUrl ?? null,
      domain,
      input.title,
      input.description ?? null,
      content,
      urlTerms(url),
      input.language ?? null,
      input.publishedAt ?? null,
      input.author ?? null,
      input.fetchedAt ?? now,
      now,
      input.source ?? 'manual',
      content ? content.split(' ').length : 0,
      hash,
      sh.toString(16).padStart(16, '0'),
      duplicateOf,
      JSON.stringify(input.metadata ?? {}),
    ];
    const [row] = await this.run<{ id: string; inserted: boolean }>(
      `INSERT INTO ${t} (url, canonical_url, domain, title, description, content, url_terms, language, published_at, author, fetched_at, indexed_at, source, word_count, content_hash, simhash, duplicate_of, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (url) DO UPDATE SET canonical_url=EXCLUDED.canonical_url, domain=EXCLUDED.domain, title=EXCLUDED.title, description=EXCLUDED.description,
         content=EXCLUDED.content, url_terms=EXCLUDED.url_terms, language=EXCLUDED.language, published_at=EXCLUDED.published_at, author=EXCLUDED.author,
         fetched_at=EXCLUDED.fetched_at, indexed_at=EXCLUDED.indexed_at, source=EXCLUDED.source, word_count=EXCLUDED.word_count,
         content_hash=EXCLUDED.content_hash, simhash=EXCLUDED.simhash, duplicate_of=EXCLUDED.duplicate_of, metadata=EXCLUDED.metadata
       RETURNING id, (xmax = 0) AS inserted`,
      values,
    );
    const id = Number(row!.id);
    return { id, status: duplicateOf !== null ? 'duplicate' : row!.inserted ? 'inserted' : 'updated', duplicateOf };
  }

  /**
   * Builds a tsquery expression from a parsed query, with bound parameters only. Terms are AND-ed
   * (prefix match on the last term of 3+ characters), phrases use `phraseto_tsquery`, exclusions are negated.
   */
  private tsQuery(parsed: ParsedQuery, params: unknown[]): string {
    const cfg = `'${this.tsConfig}'::regconfig`;
    const bind = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const parts: string[] = [];
    parsed.terms.forEach((term, i) => {
      // Terms are normalized to letters and digits, so `term:*` is valid tsquery syntax.
      if (i === parsed.terms.length - 1 && term.length >= 3 && /^[\p{L}\p{N}]+$/u.test(term)) parts.push(`to_tsquery(${cfg}, ${bind(`${term}:*`)})`);
      else parts.push(`plainto_tsquery(${cfg}, ${bind(term)})`);
    });
    for (const p of parsed.phrases) parts.push(`phraseto_tsquery(${cfg}, ${bind(p)})`);
    if (!parts.length) return '';
    let expr = parts.join(' && ');
    if (parsed.excluded.length) expr = `(${expr}) && !!(${parsed.excluded.map((e) => `plainto_tsquery(${cfg}, ${bind(e)})`).join(' || ')})`;
    return expr;
  }

  async query(query: string, options: IndexQueryOptions = {}): Promise<IndexQueryResult> {
    const parsed = parseQuery(query);
    const params: unknown[] = [];
    const tsq = this.tsQuery(parsed, params);
    if (!tsq) return { query, ftsQuery: '', total: 0, hits: [] };
    const limit = Math.min(Math.max(options.limit ?? 10, 1), 100);
    const offset = Math.max(options.offset ?? 0, 0);
    const bind = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where: string[] = ['d.fts @@ q.q'];
    if (!options.includeDuplicates) where.push('d.duplicate_of IS NULL');
    const domains = [...(options.domains ?? []), ...parsed.sites];
    if (domains.length) where.push(`(${domains.map((dm) => `(d.domain = ${bind(dm)} OR d.domain LIKE ${bind(`%.${dm}`)})`).join(' OR ')})`);
    for (const dm of options.excludeDomains ?? []) where.push(`NOT (d.domain = ${bind(dm)} OR d.domain LIKE ${bind(`%.${dm}`)})`);
    if (options.language) where.push(`(d.language = ${bind(options.language)} OR d.language LIKE ${bind(`${options.language}-%`)})`);
    if (options.publishedAfter) where.push(`d.published_at IS NOT NULL AND d.published_at >= ${bind(options.publishedAfter)}`);
    if (options.publishedBefore) where.push(`d.published_at IS NOT NULL AND d.published_at <= ${bind(options.publishedBefore)}`);
    const t = this.table;
    // A query made only of stop words has no lexemes; numnode() = 0 then, and nothing can match.
    const base = `FROM ${t} d, (SELECT ${tsq} AS q) q WHERE numnode(q.q) > 0 AND ${where.join(' AND ')}`;
    const window = Math.min(500, offset + limit * 5);
    const [count] = await this.run<{ n: string }>(`SELECT COUNT(*) AS n ${base}`, params);
    const total = Number(count?.n ?? 0);
    // Field weights {D, C, B, A} = content 0.1, URL words 0.2, description 0.4, title 1.0 (mirrors the SQLite BM25 weights 10/4/2/1).
    const rows = total
      ? await this.run<RankedRow>(
          `SELECT d.id, d.url, d.canonical_url, d.domain, d.title, d.description, d.language, d.published_at, d.author, d.fetched_at, d.indexed_at,
                  d.source, d.word_count, d.content_hash, d.simhash, d.duplicate_of, d.metadata,
                  ts_rank('{0.1, 0.2, 0.4, 1.0}', d.fts, q.q, 1) AS rank
           ${base} ORDER BY rank DESC, d.id LIMIT ${bind(window)}`,
          params,
        )
      : [];
    const ordered = rerankHits(rows, parsed, (r) => Number(r.rank), 0.1, options.perDomainLimit);
    const page = ordered.slice(offset, offset + limit);
    const ids = page.map((p) => p.r.id);
    const contents = ids.length
      ? await this.run<{ id: string; content: string; description: string | null }>(`SELECT id, content, description FROM ${t} WHERE id = ANY($1::bigint[])`, [
          ids.map(String),
        ])
      : [];
    const byId = new Map(contents.map((c) => [Number(c.id), c]));
    const terms = [...parsed.terms, ...parsed.phrases.flatMap((p) => p.split(' '))];
    const hits: IndexHit[] = page.map((s) => {
      const c = byId.get(Number(s.r.id));
      return {
        doc: rowToDoc(s.r),
        score: Math.round(s.score * 1000) / 1000,
        bm25: Math.round(s.raw * 10000) / 10000,
        snippet: c ? makeSnippet(c.content, c.description, terms) : '',
      };
    });
    return { query, ftsQuery: `tsquery: ${[...parsed.terms, ...parsed.phrases.map((p) => `"${p}"`)].join(' & ')}`, total, hits };
  }

  async get(url: string): Promise<IndexedDocument | null> {
    const [row] = await this.run<DocRow>(`SELECT * FROM ${this.table} WHERE url = $1`, [normalizeUrl(url)]);
    return row ? rowToDoc(row) : null;
  }

  async getContent(url: string): Promise<string | null> {
    const [row] = await this.run<{ content: string }>(`SELECT content FROM ${this.table} WHERE url = $1`, [normalizeUrl(url)]);
    return row?.content ?? null;
  }

  async remove(url: string): Promise<boolean> {
    const rows = await this.run<{ id: string }>(`DELETE FROM ${this.table} WHERE url = $1 RETURNING id`, [normalizeUrl(url)]);
    return rows.length > 0;
  }

  async list(options: { limit?: number; offset?: number; domain?: string } = {}): Promise<IndexedDocument[]> {
    const limit = Math.min(options.limit ?? 50, 1000);
    const offset = Math.max(options.offset ?? 0, 0);
    const rows = options.domain
      ? await this.run<DocRow>(`SELECT * FROM ${this.table} WHERE domain = $1 ORDER BY indexed_at DESC, id DESC LIMIT $2 OFFSET $3`, [
          options.domain,
          limit,
          offset,
        ])
      : await this.run<DocRow>(`SELECT * FROM ${this.table} ORDER BY indexed_at DESC, id DESC LIMIT $1 OFFSET $2`, [limit, offset]);
    return rows.map(rowToDoc);
  }

  async stats(): Promise<IndexStats> {
    const t = this.table;
    const [counts] = await this.run<{ documents: string; duplicates: string; domains: string; last: string | null }>(
      `SELECT COUNT(*) AS documents, COUNT(duplicate_of) AS duplicates, COUNT(DISTINCT domain) AS domains, MAX(indexed_at) AS last FROM ${t}`,
    );
    const top = await this.run<{ domain: string; n: string }>(`SELECT domain, COUNT(*) AS n FROM ${t} GROUP BY domain ORDER BY n DESC, domain LIMIT 10`);
    return {
      documents: Number(counts?.documents ?? 0),
      duplicates: Number(counts?.duplicates ?? 0),
      domains: Number(counts?.domains ?? 0),
      topDomains: top.map((r) => ({ domain: r.domain, documents: Number(r.n) })),
      lastIndexedAt: counts?.last ?? null,
      backend: 'postgres',
      path: this.target,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const fn = this.closeFn;
    this.closeFn = null;
    if (fn) await fn();
  }
}
