/**
 * Agent Memory & Context — persistent cross-task memory for AI agents.
 *
 * Stores learned knowledge, site patterns, element fingerprints, and
 * task results so an agent can reuse what it learned across sessions.
 */

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationError } from '@dream_engine/core';

export interface MemoryEntry {
  id: string;
  type: 'site-pattern' | 'element-fingerprint' | 'task-result' | 'preference' | 'context';
  /** Key for lookup (e.g., domain, selector, task name). */
  key: string;
  /** The stored data. */
  data: unknown;
  /** When this entry was created. */
  createdAt: string;
  /** When this entry was last accessed. */
  accessedAt: string;
  /** Access count. */
  accessCount: number;
  /** Optional expiry (ISO date). */
  expiresAt?: string;
}

export interface MemoryQuery {
  type?: MemoryEntry['type'];
  key?: string;
  limit?: number;
}

export class AgentMemory {
  private entries = new Map<string, MemoryEntry>();
  private storePath: string;

  constructor(dataDir: string) {
    this.storePath = join(dataDir, 'agent-memory.json');
    this.load();
  }

  /** Stores an entry. */
  store(type: MemoryEntry['type'], key: string, data: unknown): MemoryEntry {
    const entry: MemoryEntry = {
      id: `${type}-${key}-${Date.now().toString(36)}`,
      type,
      key,
      data,
      createdAt: new Date().toISOString(),
      accessedAt: new Date().toISOString(),
      accessCount: 1,
    };
    this.entries.set(entry.id, entry);
    this.save();
    return entry;
  }

  /** Retrieves entries matching a query. */
  query(query: MemoryQuery = {}): MemoryEntry[] {
    let results = [...this.entries.values()];
    if (query.type) results = results.filter((e) => e.type === query.type);
    if (query.key) results = results.filter((e) => e.key === query.key || e.key.includes(query.key!));

    // Sort by access count (most used first)
    results.sort((a, b) => b.accessCount - a.accessCount);

    const limit = query.limit ?? 20;
    return results.slice(0, limit);
  }

  /** Gets a specific entry by type and key. */
  get(type: MemoryEntry['type'], key: string): MemoryEntry | undefined {
    const entry = [...this.entries.values()].find((e) => e.type === type && e.key === key);
    if (entry) {
      entry.accessCount++;
      entry.accessedAt = new Date().toISOString();
      this.save();
    }
    return entry;
  }

  /** Deletes an entry by ID. */
  delete(id: string): boolean {
    return this.entries.delete(id);
  }

  /** Clears expired entries. */
  prune(): number {
    const now = Date.now();
    let removed = 0;
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt && new Date(entry.expiresAt).getTime() < now) {
        this.entries.delete(id);
        removed++;
      }
    }
    if (removed > 0) this.save();
    return removed;
  }

  /** Gets memory statistics. */
  stats(): { total: number; byType: Record<string, number>; oldest: string | null; newest: string | null } {
    const byType: Record<string, number> = {};
    const entries = [...this.entries.values()];
    for (const e of entries) {
      byType[e.type] = (byType[e.type] ?? 0) + 1;
    }
    const sorted = entries.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    return {
      total: entries.length,
      byType,
      oldest: sorted[0]?.createdAt ?? null,
      newest: sorted[sorted.length - 1]?.createdAt ?? null,
    };
  }

  private load(): void {
    if (!existsSync(this.storePath)) return;
    try {
      const data = JSON.parse(readFileSync(this.storePath, 'utf8')) as MemoryEntry[];
      for (const entry of data) {
        this.entries.set(entry.id, entry);
      }
    } catch {
      // Corrupt store — start fresh
    }
  }

  private save(): void {
    mkdirSync(join(this.storePath, '..'), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify([...this.entries.values()], null, 2));
  }
}

/**
 * Convenience: creates and returns an AgentMemory instance.
 */
export function createAgentMemory(dataDir: string): AgentMemory {
  if (!dataDir) throw new ValidationError('dataDir is required');
  return new AgentMemory(dataDir);
}

export { ValidationError };
