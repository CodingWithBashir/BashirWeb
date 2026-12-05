import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationError } from '@dream_engine/core';
import { resolveSafePath } from '@dream_engine/security';
import type { Database } from './sqlite.js';

const ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * Stores JSON documents as individual files in a directory using atomic writes.
 * Document ids are validated and resolved safely (no traversal).
 */
export class JsonDocumentStore<T> {
  constructor(
    private readonly dir: string,
    private readonly options: { sensitive?: boolean } = {},
  ) {
    mkdirSync(dir, { recursive: true, mode: options.sensitive ? 0o700 : 0o755 });
  }

  private pathFor(id: string): string {
    if (!ID_PATTERN.test(id) || id.startsWith('.')) throw new ValidationError(`Invalid document id: ${id}`);
    return resolveSafePath(this.dir, `${id}.json`);
  }

  save(id: string, doc: T): void {
    const path = this.pathFor(id);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2), { mode: this.options.sensitive ? 0o600 : 0o644 });
    renameSync(tmp, path);
    if (this.options.sensitive) chmodSync(path, 0o600);
  }

  get(id: string): T | undefined {
    const path = this.pathFor(id);
    if (!existsSync(path)) return undefined;
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  }

  has(id: string): boolean {
    return existsSync(this.pathFor(id));
  }

  delete(id: string): boolean {
    const path = this.pathFor(id);
    if (!existsSync(path)) return false;
    rmSync(path);
    return true;
  }

  list(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -5))
      .sort();
  }

  get directory(): string {
    return this.dir;
  }
}

/** SQLite-backed key/value store with optional TTL, used for caches and history. */
export class KeyValueStore {
  constructor(
    private readonly db: Database,
    private readonly table = 'kv',
  ) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(table)) throw new ValidationError(`Invalid table name: ${table}`);
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER, updated_at INTEGER NOT NULL)`);
  }

  set(key: string, value: unknown, ttlMs?: number): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO ${this.table} (key, value, expires_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at, updated_at=excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), ttlMs ? now + ttlMs : null, now);
  }

  get<T>(key: string): T | undefined {
    const row = this.db.prepare(`SELECT value, expires_at FROM ${this.table} WHERE key = ?`).get(key) as
      { value: string; expires_at: number | null } | undefined;
    if (!row) return undefined;
    if (row.expires_at !== null && row.expires_at < Date.now()) {
      this.delete(key);
      return undefined;
    }
    return JSON.parse(row.value) as T;
  }

  delete(key: string): void {
    this.db.prepare(`DELETE FROM ${this.table} WHERE key = ?`).run(key);
  }

  /** Removes expired entries; returns number removed. */
  purgeExpired(): number {
    const r = this.db.prepare(`DELETE FROM ${this.table} WHERE expires_at IS NOT NULL AND expires_at < ?`).run(Date.now());
    return Number(r.changes);
  }

  size(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM ${this.table}`).get() as { n: number };
    return Number(row.n);
  }
}

/** Directories of the standard BashirWeb data directory layout. */
export interface DataDirLayout {
  root: string;
  /** Saved session storage state (0700). */
  sessions: string;
  /** Workflow definitions and run checkpoints. */
  workflows: string;
  /** Agent engine tasks and audit logs (0700). */
  agent: string;
  downloads: string;
  screenshots: string;
  /** Search index (`index.db`) and crawl history / response cache (`meta.db`). */
  search: string;
}

/** Creates the standard BashirWeb data directory layout. */
export function ensureDataDir(dataDir: string): DataDirLayout {
  const layout: DataDirLayout = {
    root: dataDir,
    sessions: join(dataDir, 'sessions'),
    workflows: join(dataDir, 'workflows'),
    agent: join(dataDir, 'agent'),
    downloads: join(dataDir, 'downloads'),
    screenshots: join(dataDir, 'screenshots'),
    search: join(dataDir, 'search'),
  };
  mkdirSync(layout.root, { recursive: true });
  mkdirSync(layout.sessions, { recursive: true, mode: 0o700 });
  mkdirSync(layout.workflows, { recursive: true });
  mkdirSync(layout.agent, { recursive: true, mode: 0o700 });
  mkdirSync(layout.downloads, { recursive: true });
  mkdirSync(layout.screenshots, { recursive: true });
  mkdirSync(layout.search, { recursive: true });
  return layout;
}
