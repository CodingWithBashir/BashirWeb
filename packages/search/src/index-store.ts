import { SearchError, fnv1a64, getDomain, hammingDistance, normalizeText, normalizeUrl, simhash, truncate } from '@dream_engine/core';
import { hasFts5, openDatabase, transaction, type Database } from '@dream_engine/storage';

export interface IndexDocumentInput {
  url: string;
  title: string;
  description?: string | null;
  content: string;
  canonicalUrl?: string | null;
  language?: string | null;
  publishedAt?: string | null;
  author?: string | null;
  /** Where the document came from (e.g. "crawler", "manual", "live"). */
  source?: string;
  metadata?: Record<string, unknown>;
  fetchedAt?: string;
}

export interface IndexedDocument {
  id: number;
  url: string;
  canonicalUrl: string | null;
  domain: string;
  title: string;
  description: string | null;
  language: string | null;
  publishedAt: string | null;
  author: string | null;
  fetchedAt: string;
  indexedAt: string;
  source: string;
  wordCount: number;
  contentHash: string;
  duplicateOf: number | null;
  metadata: Record<string, unknown>;
}

export interface IndexResult {
  id: number;
  status: 'inserted' | 'updated' | 'unchanged' | 'duplicate';
  duplicateOf: number | null;
}

export interface IndexQueryOptions {
  limit?: number;
  offset?: number;
  domains?: string[];
  excludeDomains?: string[];
  language?: string;
  publishedAfter?: string;
  publishedBefore?: string;
  /** Maximum results per domain (diversity). Default unlimited. */
  perDomainLimit?: number;
  includeDuplicates?: boolean;
}

export interface IndexHit {
  doc: IndexedDocument;
  /** Relevance in [0,1]: the backend's raw relevance normalized, plus title/phrase boosts. Comparable only within one query. */
  score: number;
  /** Raw backend relevance: weighted BM25 magnitude for SQLite FTS5, weighted `ts_rank` for Postgres. */
  bm25: number;
  snippet: string;
}

export interface IndexQueryResult {
  query: string;
  ftsQuery: string;
  total: number;
  hits: IndexHit[];
}

export interface IndexStats {
  documents: number;
  duplicates: number;
  domains: number;
  topDomains: Array<{ domain: string; documents: number }>;
  lastIndexedAt: string | null;
  backend: 'sqlite-fts5' | 'postgres';
  /** SQLite file path, or the Postgres target without credentials (`postgres://host:port/db#table`). */
  path: string;
}

/** Common interface for index backends. SQLite FTS5 ships built in; implement this to plug in another store. */
export interface SearchIndexBackend {
  readonly kind: string;
  upsert(doc: IndexDocumentInput): Promise<IndexResult>;
  query(query: string, options?: IndexQueryOptions): Promise<IndexQueryResult>;
  get(url: string): Promise<IndexedDocument | null>;
  remove(url: string): Promise<boolean>;
  stats(): Promise<IndexStats | Record<string, unknown>>;
  list(options?: { limit?: number; offset?: number; domain?: string }): Promise<IndexedDocument[]>;
  close(): Promise<void>;
}

export interface ParsedQuery {
  terms: string[];
  phrases: string[];
  excluded: string[];
  sites: string[];
}

/** Parses a user query: "quoted phrases", -excluded, site:example.com. */
export function parseQuery(query: string): ParsedQuery {
  const phrases: string[] = [];
  const sites: string[] = [];
  const excluded: string[] = [];
  let rest = query.replace(/"([^"]+)"/g, (_, p: string) => {
    const n = normalizeText(p);
    if (n) phrases.push(n);
    return ' ';
  });
  rest = rest.replace(/(^|\s)site:([^\s]+)/gi, (_, pre: string, s: string) => {
    sites.push(
      s
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, ''),
    );
    return pre;
  });
  rest = rest.replace(/(^|\s)-(\S+)/g, (_, pre: string, t: string) => {
    const n = normalizeText(t);
    if (n) excluded.push(...n.split(' '));
    return pre;
  });
  const terms = normalizeText(rest).split(' ').filter(Boolean);
  return { terms, phrases, excluded, sites };
}

/** Builds a safe FTS5 MATCH expression (every token quoted; prefix match on the last term). */
export function toFtsQuery(parsed: ParsedQuery, prefixLast = true): string {
  const parts: string[] = [];
  parsed.terms.forEach((t, i) => {
    const q = `"${t.replace(/"/g, '""')}"`;
    parts.push(prefixLast && i === parsed.terms.length - 1 && t.length >= 3 ? `${q}*` : q);
  });
  for (const p of parsed.phrases) parts.push(`"${p.replace(/"/g, '""')}"`);
  let expr = parts.join(' AND ');
  if (expr && parsed.excluded.length) expr = `(${expr}) NOT (${parsed.excluded.map((e) => `"${e.replace(/"/g, '""')}"`).join(' OR ')})`;
  return expr;
}

/** Re-ranks backend hits: normalizes the raw relevance to [0,1) and adds title/phrase boosts; applies per-domain limits. Shared by all built-in backends. */
export function rerankHits<T extends { title: string; domain: string }>(
  rows: T[],
  parsed: ParsedQuery,
  raw: (row: T) => number,
  half: number,
  perDomainLimit?: number,
): Array<{ r: T; raw: number; score: number }> {
  const allTerms = [...parsed.terms, ...parsed.phrases];
  const scored = rows.map((r) => {
    const title = normalizeText(r.title);
    let boost = 0;
    if (parsed.phrases.some((p) => title.includes(p)) || (parsed.terms.length > 1 && title.includes(parsed.terms.join(' ')))) boost += 0.15;
    const titleHits = allTerms.filter((t) => title.includes(t)).length;
    if (allTerms.length) boost += 0.1 * (titleHits / allTerms.length);
    const value = raw(r);
    // value / (value + half): 0.5 when the raw relevance equals `half`.
    const base01 = value > 0 ? value / (value + half) : 0;
    return { r, raw: value, score: Math.min(1, base01 * 0.75 + boost) };
  });
  scored.sort((a, b) => b.score - a.score);
  if (!perDomainLimit) return scored;
  const counts = new Map<string, number>();
  return scored.filter((s) => {
    const n = counts.get(s.r.domain) ?? 0;
    if (n >= perDomainLimit) return false;
    counts.set(s.r.domain, n + 1);
    return true;
  });
}

/** A text window around the first matched term (stem-tolerant), or the description when nothing matches. */
export function makeSnippet(content: string, description: string | null, terms: string[]): string {
  const lower = content.toLowerCase();
  let pos = -1;
  for (const raw of terms) {
    const t = raw.toLowerCase();
    if (!t) continue;
    const stem = t.length > 5 ? t.slice(0, t.length - 2) : t;
    pos = lower.indexOf(stem);
    if (pos >= 0) break;
  }
  if (pos < 0) return truncate(description ?? content, 240);
  const start = Math.max(0, pos - 80);
  return `${start > 0 ? '…' : ''}${truncate(content.slice(start, start + 260), 240)}`;
}

/** Normalized URL host and path words, indexed so `site` and path words match. */
export function urlTerms(url: string): string {
  try {
    const u = new URL(url);
    return normalizeText(`${u.hostname} ${u.pathname}`);
  } catch {
    return '';
  }
}

export interface DocRow {
  id: number;
  url: string;
  canonical_url: string | null;
  domain: string;
  title: string;
  description: string | null;
  language: string | null;
  published_at: string | null;
  author: string | null;
  fetched_at: string;
  indexed_at: string;
  source: string;
  word_count: number;
  content_hash: string;
  simhash: string;
  duplicate_of: number | null;
  metadata: string;
}

export function rowToDoc(r: DocRow): IndexedDocument {
  return {
    id: Number(r.id),
    url: r.url,
    canonicalUrl: r.canonical_url,
    domain: r.domain,
    title: r.title,
    description: r.description,
    language: r.language,
    publishedAt: r.published_at,
    author: r.author,
    fetchedAt: r.fetched_at,
    indexedAt: r.indexed_at,
    source: r.source,
    wordCount: Number(r.word_count),
    contentHash: r.content_hash,
    duplicateOf: r.duplicate_of === null ? null : Number(r.duplicate_of),
    metadata: JSON.parse(r.metadata || '{}') as Record<string, unknown>,
  };
}

/**
 * Local full-text index on SQLite FTS5 (Porter stemming, unicode tokenizer).
 * Performs exact (content hash) and near-duplicate (SimHash) detection.
 */
export class SqliteSearchIndex implements SearchIndexBackend {
  readonly kind = 'sqlite-fts5';
  private readonly db: Database;

  constructor(readonly path: string) {
    this.db = openDatabase(path);
    if (!hasFts5(this.db))
      throw new SearchError(
        `The SQLite bundled with Node.js ${process.versions.node} has no FTS5. Use Node.js 22.16+ (22.x) or 24+, or set search.indexBackend to "postgres".`,
      );
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        canonical_url TEXT,
        domain TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        content TEXT NOT NULL,
        language TEXT,
        published_at TEXT,
        author TEXT,
        fetched_at TEXT NOT NULL,
        indexed_at TEXT NOT NULL,
        source TEXT NOT NULL,
        word_count INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        simhash TEXT NOT NULL,
        duplicate_of INTEGER REFERENCES documents(id) ON DELETE SET NULL,
        metadata TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS documents_domain ON documents(domain);
      CREATE INDEX IF NOT EXISTS documents_hash ON documents(content_hash);
      CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
        title, description, content, url_terms,
        content='', contentless_delete=1, tokenize='porter unicode61 remove_diacritics 2'
      );
    `);
  }

  async upsert(input: IndexDocumentInput): Promise<IndexResult> {
    return this.upsertSync(input);
  }

  upsertSync(input: IndexDocumentInput): IndexResult {
    const url = normalizeUrl(input.url);
    const content = input.content.replace(/\s+/g, ' ').trim();
    if (!content && !input.title) throw new SearchError('Cannot index an empty document', { details: { url } });
    const hash = fnv1a64(normalizeText(content));
    const sh = simhash(`${input.title} ${content}`);
    const domain = getDomain(url);
    const now = new Date().toISOString();
    return transaction(this.db, () => {
      const existing = this.db.prepare('SELECT id, content_hash, title, description FROM documents WHERE url = ?').get(url) as
        { id: number; content_hash: string; title: string; description: string | null } | undefined;
      if (existing && existing.content_hash === hash && existing.title === input.title && (existing.description ?? null) === (input.description ?? null)) {
        this.db.prepare('UPDATE documents SET fetched_at = ? WHERE id = ?').run(input.fetchedAt ?? now, existing.id);
        return { id: Number(existing.id), status: 'unchanged', duplicateOf: null };
      }
      // Exact duplicate under a different URL, or near-duplicate (SimHash distance <= 3) on the same domain.
      let duplicateOf: number | null = null;
      const exact = this.db.prepare('SELECT id FROM documents WHERE content_hash = ? AND url != ? AND duplicate_of IS NULL LIMIT 1').get(hash, url) as
        { id: number } | undefined;
      if (exact) duplicateOf = Number(exact.id);
      else if (content.length > 200) {
        const sameDomain = this.db
          .prepare('SELECT id, simhash FROM documents WHERE domain = ? AND url != ? AND duplicate_of IS NULL LIMIT 2000')
          .all(domain, url) as Array<{ id: number; simhash: string }>;
        for (const row of sameDomain) {
          if (hammingDistance(BigInt(`0x${row.simhash}`), sh) <= 3) {
            duplicateOf = Number(row.id);
            break;
          }
        }
      }
      const values = [
        input.canonicalUrl ?? null,
        domain,
        input.title,
        input.description ?? null,
        content,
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
      ] as const;
      let id: number;
      if (existing) {
        id = Number(existing.id);
        this.db
          .prepare(
            'UPDATE documents SET canonical_url=?, domain=?, title=?, description=?, content=?, language=?, published_at=?, author=?, fetched_at=?, indexed_at=?, source=?, word_count=?, content_hash=?, simhash=?, duplicate_of=?, metadata=? WHERE id=?',
          )
          .run(...values, id);
        this.db.prepare('DELETE FROM documents_fts WHERE rowid = ?').run(id);
      } else {
        const r = this.db
          .prepare(
            'INSERT INTO documents (url, canonical_url, domain, title, description, content, language, published_at, author, fetched_at, indexed_at, source, word_count, content_hash, simhash, duplicate_of, metadata) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          )
          .run(url, ...values);
        id = Number(r.lastInsertRowid);
      }
      this.db
        .prepare('INSERT INTO documents_fts (rowid, title, description, content, url_terms) VALUES (?,?,?,?,?)')
        .run(id, input.title, input.description ?? '', content, urlTerms(url));
      return { id, status: duplicateOf !== null ? 'duplicate' : existing ? 'updated' : 'inserted', duplicateOf };
    });
  }

  async query(query: string, options: IndexQueryOptions = {}): Promise<IndexQueryResult> {
    const parsed = parseQuery(query);
    const fts = toFtsQuery(parsed);
    if (!fts) return { query, ftsQuery: '', total: 0, hits: [] };
    const limit = Math.min(Math.max(options.limit ?? 10, 1), 100);
    const offset = Math.max(options.offset ?? 0, 0);
    const where: string[] = ['documents_fts MATCH ?'];
    const params: Array<string | number> = [fts];
    if (!options.includeDuplicates) where.push('d.duplicate_of IS NULL');
    const domains = [...(options.domains ?? []), ...parsed.sites];
    if (domains.length) {
      where.push(`(${domains.map(() => '(d.domain = ? OR d.domain LIKE ?)').join(' OR ')})`);
      for (const dm of domains) params.push(dm, `%.${dm}`);
    }
    for (const dm of options.excludeDomains ?? []) {
      where.push('NOT (d.domain = ? OR d.domain LIKE ?)');
      params.push(dm, `%.${dm}`);
    }
    if (options.language) {
      where.push('(d.language = ? OR d.language LIKE ?)');
      params.push(options.language, `${options.language}-%`);
    }
    if (options.publishedAfter) {
      where.push('d.published_at IS NOT NULL AND d.published_at >= ?');
      params.push(options.publishedAfter);
    }
    if (options.publishedBefore) {
      where.push('d.published_at IS NOT NULL AND d.published_at <= ?');
      params.push(options.publishedBefore);
    }
    const base = `FROM documents_fts JOIN documents d ON d.id = documents_fts.rowid WHERE ${where.join(' AND ')}`;
    let total: number;
    let rows: Array<DocRow & { rank: number }>;
    try {
      total = Number((this.db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...params) as { n: number }).n);
      // Fetch a window large enough for re-ranking and per-domain diversity.
      const window = Math.min(500, offset + limit * 5);
      rows = this.db
        .prepare(`SELECT d.*, bm25(documents_fts, 10.0, 4.0, 1.0, 2.0) AS rank ${base} ORDER BY rank LIMIT ?`)
        .all(...params, window) as unknown as Array<DocRow & { rank: number }>;
    } catch (error) {
      throw new SearchError(`Index query failed: ${(error as Error).message}`, { cause: error, details: { query } });
    }
    // FTS5 bm25 is negative; larger magnitude = better.
    const ordered = rerankHits(rows, parsed, (r) => -Number(r.rank), 5, options.perDomainLimit);
    const page = ordered.slice(offset, offset + limit);
    const hits: IndexHit[] = page.map((s) => ({
      doc: rowToDoc(s.r),
      score: Math.round(s.score * 1000) / 1000,
      bm25: Math.round(s.raw * 1000) / 1000,
      snippet: this.snippet(s.r.id, fts),
    }));
    return { query, ftsQuery: fts, total, hits };
  }

  private snippet(id: number, fts: string): string {
    const row = this.db.prepare('SELECT content, description FROM documents WHERE id = ?').get(id) as
      { content: string; description: string | null } | undefined;
    if (!row) return '';
    return makeSnippet(
      row.content,
      row.description,
      [...fts.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? ''),
    );
  }

  async get(url: string): Promise<IndexedDocument | null> {
    const row = this.db.prepare('SELECT * FROM documents WHERE url = ?').get(normalizeUrl(url)) as DocRow | undefined;
    return row ? rowToDoc(row) : null;
  }

  async getContent(url: string): Promise<string | null> {
    const row = this.db.prepare('SELECT content FROM documents WHERE url = ?').get(normalizeUrl(url)) as { content: string } | undefined;
    return row?.content ?? null;
  }

  async remove(url: string): Promise<boolean> {
    const n = normalizeUrl(url);
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT id FROM documents WHERE url = ?').get(n) as { id: number } | undefined;
      if (!row) return false;
      this.db.prepare('DELETE FROM documents_fts WHERE rowid = ?').run(row.id);
      this.db.prepare('DELETE FROM documents WHERE id = ?').run(row.id);
      return true;
    });
  }

  async list(options: { limit?: number; offset?: number; domain?: string } = {}): Promise<IndexedDocument[]> {
    const limit = Math.min(options.limit ?? 50, 1000);
    const rows = options.domain
      ? (this.db
          .prepare('SELECT * FROM documents WHERE domain = ? ORDER BY indexed_at DESC LIMIT ? OFFSET ?')
          .all(options.domain, limit, options.offset ?? 0) as unknown as DocRow[])
      : (this.db.prepare('SELECT * FROM documents ORDER BY indexed_at DESC LIMIT ? OFFSET ?').all(limit, options.offset ?? 0) as unknown as DocRow[]);
    return rows.map(rowToDoc);
  }

  async stats(): Promise<IndexStats> {
    const docs = Number((this.db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number }).n);
    const dups = Number((this.db.prepare('SELECT COUNT(*) AS n FROM documents WHERE duplicate_of IS NOT NULL').get() as { n: number }).n);
    const domains = Number((this.db.prepare('SELECT COUNT(DISTINCT domain) AS n FROM documents').get() as { n: number }).n);
    const top = this.db.prepare('SELECT domain, COUNT(*) AS n FROM documents GROUP BY domain ORDER BY n DESC LIMIT 10').all() as Array<{
      domain: string;
      n: number;
    }>;
    const last = this.db.prepare('SELECT MAX(indexed_at) AS t FROM documents').get() as { t: string | null };
    return {
      documents: docs,
      duplicates: dups,
      domains,
      topDomains: top.map((t) => ({ domain: t.domain, documents: Number(t.n) })),
      lastIndexedAt: last.t,
      backend: 'sqlite-fts5',
      path: this.path,
    };
  }

  /** Underlying database (shared with crawl history and caches). */
  get database(): Database {
    return this.db;
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
