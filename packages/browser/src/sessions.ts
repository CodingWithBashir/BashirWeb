import { existsSync, readFileSync, rmSync } from 'node:fs';
import { SessionError, ValidationError, createId } from '@dream_engine/core';
import { JsonDocumentStore } from '@dream_engine/storage';
import { resolveSafePath } from '@dream_engine/security';
import type { StorageState } from './adapter/types.js';
import type { BashirContext } from './context.js';
import type { BrowserManager } from './manager.js';
import type { NewContextOptions } from './browser.js';
import type { BashirPage } from './page.js';

export type SessionStatus = 'active' | 'paused' | 'expired' | 'destroyed';

export interface SessionInfo {
  id: string;
  name: string;
  status: SessionStatus;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string | null;
  owner: string | null;
  metadata: Record<string, string>;
  pages: Array<{ id: string; url: string }>;
  persisted: boolean;
}

export interface CreateSessionOptions {
  id?: string;
  name?: string;
  /** Owner identifier (used by the hosted server for isolation). */
  owner?: string;
  metadata?: Record<string, string>;
  /** Absolute lifetime in ms (0 = unlimited). */
  ttl?: number;
  /** Idle timeout in ms (0 = unlimited). */
  idleTimeout?: number;
  /** Restore authentication state from a saved session id or a storage state object. */
  restoreFrom?: string | StorageState;
  context?: Omit<NewContextOptions, 'storageState'>;
}

interface StoredSession {
  id: string;
  name: string;
  owner: string | null;
  metadata: Record<string, string>;
  savedAt: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A named, isolated browser session (one context, any number of tabs). */
export class BrowserSession {
  status: SessionStatus = 'active';
  readonly createdAt = new Date();
  lastActivityAt = new Date();

  constructor(
    readonly id: string,
    readonly name: string,
    readonly context: BashirContext,
    readonly owner: string | null,
    readonly metadata: Record<string, string>,
    readonly ttl: number,
    readonly idleTimeout: number,
  ) {}

  touch(): void {
    this.lastActivityAt = new Date();
  }

  async newPage(): Promise<BashirPage> {
    this.assertActive();
    this.touch();
    return this.context.newPage();
  }

  pages(): BashirPage[] {
    return this.context.pages();
  }

  getPage(pageId: string): BashirPage {
    const page = this.context.getPage(pageId);
    if (!page) throw new SessionError(`Page ${pageId} not found in session ${this.id}`);
    return page;
  }

  assertActive(): void {
    if (this.status !== 'active') throw new SessionError(`Session ${this.id} is ${this.status}`, { details: { sessionId: this.id, status: this.status } });
  }

  expiresAt(): Date | null {
    const candidates: number[] = [];
    if (this.ttl > 0) candidates.push(this.createdAt.getTime() + this.ttl);
    if (this.idleTimeout > 0) candidates.push(this.lastActivityAt.getTime() + this.idleTimeout);
    return candidates.length ? new Date(Math.min(...candidates)) : null;
  }

  info(persisted: boolean): SessionInfo {
    const exp = this.expiresAt();
    return {
      id: this.id,
      name: this.name,
      status: this.status,
      createdAt: this.createdAt.toISOString(),
      lastActivityAt: this.lastActivityAt.toISOString(),
      expiresAt: exp ? exp.toISOString() : null,
      owner: this.owner,
      metadata: { ...this.metadata },
      pages: this.pages().map((p) => ({ id: p.id, url: p.url() })),
      persisted,
    };
  }
}

/**
 * Manages isolated browser sessions on top of a shared browser process: create, pause/resume,
 * persist/restore authentication state, expire and destroy. Sessions never share cookies.
 */
export class SessionManager {
  private readonly sessions = new Map<string, BrowserSession>();
  /** Persisted-only records: sessions whose metadata survived a restart but have no live context. */
  private readonly persisted = new Map<string, StoredSession>();
  private readonly store: JsonDocumentStore<StoredSession>;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly manager: BrowserManager,
    private readonly sessionsDir: string,
  ) {
    this.store = new JsonDocumentStore<StoredSession>(sessionsDir, { sensitive: true });
  }

  /** Whether session records are persisted to disk automatically. */
  private get persistRecords(): boolean {
    return this.manager.services.config.sessions.persistRecords !== false;
  }

  /**
   * Loads persisted session records from disk so they reappear after a restart.
   * Live browser contexts cannot survive a restart, so these records are listed as
   * restorable (via {@link restore}) rather than as live sessions.
   */
  load(): string[] {
    this.persisted.clear();
    for (const id of this.store.list()) {
      const doc = this.store.get(id);
      if (doc) this.persisted.set(id, doc);
    }
    return [...this.persisted.keys()];
  }

  /** Starts periodic expiration checks (unref'd so it never keeps the process alive). */
  startCleanup(intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.cleanup(), intervalMs);
    this.timer.unref();
  }

  stopCleanup(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private statePath(id: string): string {
    return resolveSafePath(this.sessionsDir, `${id}.state.json`);
  }

  async create(options: CreateSessionOptions = {}): Promise<BrowserSession> {
    const id = options.id ?? createId('sess');
    if (!ID_RE.test(id)) throw new ValidationError('Session id must match [A-Za-z0-9_-]{1,64}');
    if (this.sessions.has(id)) throw new SessionError(`Session ${id} already exists`);
    let storageState: StorageState | undefined;
    if (typeof options.restoreFrom === 'string') {
      if (!ID_RE.test(options.restoreFrom)) throw new ValidationError('Invalid session id to restore from');
      const path = this.statePath(options.restoreFrom);
      if (!existsSync(path)) throw new SessionError(`No saved state for session ${options.restoreFrom}`);
      storageState = JSON.parse(readFileSync(path, 'utf8')) as StorageState;
    } else if (options.restoreFrom) storageState = options.restoreFrom;
    const browser = await this.manager.shared();
    const ctxOptions: NewContextOptions = { ...(options.context ?? {}) };
    if (storageState) ctxOptions.storageState = storageState;
    const context = await browser.newContext(ctxOptions);
    const cfg = this.manager.services.config.sessions;
    const session = new BrowserSession(
      id,
      options.name ?? id,
      context,
      options.owner ?? null,
      { ...(options.metadata ?? {}) },
      options.ttl ?? cfg.ttl,
      options.idleTimeout ?? cfg.idleTimeout,
    );
    this.sessions.set(id, session);
    this.persistRecord(session);
    this.manager.services.events.emit('session:created', { sessionId: id });
    return session;
  }

  /** Persists a session record to disk (if record persistence is enabled). */
  private persistRecord(s: BrowserSession): void {
    if (!this.persistRecords) return;
    this.store.save(s.id, { id: s.id, name: s.name, owner: s.owner, metadata: { ...s.metadata }, savedAt: new Date().toISOString() });
    this.persisted.set(s.id, { id: s.id, name: s.name, owner: s.owner, metadata: { ...s.metadata }, savedAt: new Date().toISOString() });
  }

  get(id: string, owner?: string | null): BrowserSession {
    const s = this.sessions.get(id);
    // Owner mismatch is reported as "not found" so session ids cannot be probed across tenants.
    if (!s || (owner !== undefined && s.owner !== owner)) throw new SessionError(`Session ${id} not found`, { details: { sessionId: id } });
    return s;
  }

  list(owner?: string | null): SessionInfo[] {
    const live = [...this.sessions.values()].filter((s) => owner === undefined || s.owner === owner).map((s) => s.info(this.store.has(s.id)));
    // Include persisted-only records (e.g. after a restart) that are not currently live.
    for (const s of this.persisted.values()) {
      if (this.sessions.has(s.id)) continue;
      if (owner !== undefined && s.owner !== owner) continue;
      live.push(this.persistedInfo(s));
    }
    return live;
  }

  /** Builds a SessionInfo for a persisted-only record (no live context). */
  private persistedInfo(s: StoredSession): SessionInfo {
    return {
      id: s.id,
      name: s.name,
      status: 'active',
      createdAt: s.savedAt,
      lastActivityAt: s.savedAt,
      expiresAt: null,
      owner: s.owner,
      metadata: { ...s.metadata },
      pages: [],
      persisted: true,
    };
  }

  /** Lists persisted sessions that can be restored. */
  listSaved(owner?: string | null): Array<{ id: string; name: string; savedAt: string }> {
    return this.store
      .list()
      .map((id) => this.store.get(id))
      .filter((s): s is StoredSession => Boolean(s) && (owner === undefined || s!.owner === owner))
      .map((s) => ({ id: s.id, name: s.name, savedAt: s.savedAt }));
  }

  /** Persists cookies and localStorage of a session to disk (mode 0600). */
  async save(id: string, owner?: string | null): Promise<{ id: string; path: string }> {
    if (!this.manager.services.config.sessions.persist) {
      throw new SessionError('Session persistence is disabled by configuration (sessions.persist=false)');
    }
    const s = this.get(id, owner);
    const path = this.statePath(id);
    await s.context.saveStorageState(path);
    this.store.save(id, { id, name: s.name, owner: s.owner, metadata: s.metadata, savedAt: new Date().toISOString() });
    return { id, path };
  }

  /** Creates a live session from a saved one. */
  async restore(id: string, options: Omit<CreateSessionOptions, 'restoreFrom'> = {}): Promise<BrowserSession> {
    const saved = this.store.get(id);
    if (!saved) throw new SessionError(`No saved session ${id}`);
    if (options.owner !== undefined && saved.owner !== options.owner) throw new SessionError(`No saved session ${id}`);
    const newId = options.id ?? (this.sessions.has(id) ? createId('sess') : id);
    return this.create({
      ...options,
      id: newId,
      name: options.name ?? saved.name,
      metadata: { ...saved.metadata, ...(options.metadata ?? {}) },
      restoreFrom: id,
      owner: saved.owner ?? options.owner ?? undefined,
    });
  }

  pause(id: string, owner?: string | null): SessionInfo {
    const s = this.get(id, owner);
    s.assertActive();
    s.status = 'paused';
    s.context.pause();
    this.persistRecord(s);
    return s.info(this.store.has(id));
  }

  resume(id: string, owner?: string | null): SessionInfo {
    const s = this.get(id, owner);
    if (s.status !== 'paused') throw new SessionError(`Session ${id} is not paused`);
    s.status = 'active';
    s.context.resume();
    s.touch();
    this.persistRecord(s);
    return s.info(this.store.has(id));
  }

  /** Destroys a live session. `deleteSaved` also removes persisted state. */
  async destroy(id: string, options: { owner?: string | null; deleteSaved?: boolean } = {}): Promise<void> {
    const s = this.get(id, options.owner);
    s.status = 'destroyed';
    this.sessions.delete(id);
    this.persisted.delete(id);
    await s.context.close();
    if (options.deleteSaved) {
      this.store.delete(id);
      rmSync(this.statePath(id), { force: true });
    }
    this.manager.services.events.emit('session:destroyed', { sessionId: id });
  }

  /** Expires sessions past their TTL or idle timeout. Returns expired ids. */
  async cleanup(now = Date.now()): Promise<string[]> {
    const expired: string[] = [];
    for (const s of [...this.sessions.values()]) {
      const exp = s.expiresAt();
      if (exp && exp.getTime() <= now && s.status !== 'paused') {
        s.status = 'expired';
        this.sessions.delete(s.id);
        await s.context.close().catch(() => undefined);
        this.manager.services.events.emit('session:expired', { sessionId: s.id });
        expired.push(s.id);
      }
    }
    return expired;
  }

  count(owner?: string | null): number {
    const live = [...this.sessions.values()].filter((s) => owner === undefined || s.owner === owner).length;
    const persistedOnly = [...this.persisted.values()].filter((s) => !this.sessions.has(s.id) && (owner === undefined || s.owner === owner)).length;
    return live + persistedOnly;
  }

  async closeAll(): Promise<void> {
    this.stopCleanup();
    for (const id of [...this.sessions.keys()]) await this.destroy(id).catch(() => undefined);
  }
}
