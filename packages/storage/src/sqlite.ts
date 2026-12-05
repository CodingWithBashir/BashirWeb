import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { ConfigurationError } from '@dream_engine/core';

export type Database = DatabaseSyncType;

let DatabaseCtor: (new (path: string, options?: { open?: boolean }) => DatabaseSyncType) | undefined;

/**
 * Loads `node:sqlite` once. The module is stable in practice but still flagged experimental in Node 22,
 * so the one-time ExperimentalWarning for SQLite (and only that warning) is suppressed.
 */
function loadSqlite(): new (path: string) => DatabaseSyncType {
  if (DatabaseCtor) return DatabaseCtor;
  const originalEmit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const message = typeof warning === 'string' ? warning : warning.message;
    if (/SQLite is an experimental feature/i.test(message)) return;
    return (originalEmit as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    const require = createRequire(import.meta.url);
    DatabaseCtor = (require('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType }).DatabaseSync;
  } catch (error) {
    throw new ConfigurationError('node:sqlite is not available. BashirWeb requires Node.js 22.16+ (22.x) or 24+.', { cause: error });
  } finally {
    process.emitWarning = originalEmit;
  }
  return DatabaseCtor;
}

/** Opens (and creates) a SQLite database with WAL mode and sane pragmas. Use ":memory:" for ephemeral databases. */
export function openDatabase(path: string): Database {
  const Ctor = loadSqlite();
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Ctor(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  return db;
}

/** Returns true if the SQLite build supports FTS5. */
export function hasFts5(db: Database): boolean {
  try {
    db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS temp.__bw_fts5_probe USING fts5(x); DROP TABLE temp.__bw_fts5_probe;');
    return true;
  } catch {
    return false;
  }
}

/** Runs a function inside a transaction. */
export function transaction<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
