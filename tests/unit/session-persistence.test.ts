import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager, type BrowserManager } from '@dream_engine/browser';

/** Builds a minimal BrowserManager stub sufficient for SessionManager.create(). */
function stubManager(persistRecords = true): BrowserManager {
  const context = {
    newContext: async () => ({}),
    close: async () => {},
    pause: () => {},
    resume: () => {},
    saveStorageState: async () => {},
    newPage: async () => ({}),
    pages: () => [],
    getPage: () => {
      throw new Error('no page');
    },
  };
  const browser = { newContext: async () => context };
  return {
    shared: async () => browser,
    services: {
      config: { sessions: { ttl: 0, idleTimeout: 0, persist: true, persistRecords } },
      events: { emit: () => {} },
    },
  } as unknown as BrowserManager;
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'bw-sessions-'));
}

describe('SessionManager record persistence (R9)', () => {
  it('auto-persists a session record on create', async () => {
    const dir = tempDir();
    try {
      const sm = new SessionManager(stubManager(), dir);
      const s = await sm.create({ name: 'persisted', owner: 'tok_a' });
      const path = join(dir, `${s.id}.json`);
      expect(existsSync(path)).toBe(true);
      const doc = JSON.parse(readFileSync(path, 'utf8'));
      expect(doc).toMatchObject({ id: s.id, name: 'persisted', owner: 'tok_a' });
      await sm.closeAll();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads persisted records after a restart and lists them', async () => {
    const dir = tempDir();
    try {
      // First "run": create a session so its record is persisted.
      const sm1 = new SessionManager(stubManager(), dir);
      const s = await sm1.create({ name: 'survivor', owner: 'tok_a' });
      await sm1.closeAll();

      // Second "run": a fresh SessionManager on the same dir loads the record.
      const sm2 = new SessionManager(stubManager(), dir);
      const loaded = sm2.load();
      expect(loaded).toContain(s.id);
      const listed = sm2.list('tok_a');
      const found = listed.find((info) => info.id === s.id);
      expect(found).toBeDefined();
      expect(found!.name).toBe('survivor');
      expect(found!.persisted).toBe(true);
      expect(found!.pages).toEqual([]);
      expect(sm2.count('tok_a')).toBe(1);
      // Not visible to a different owner.
      expect(sm2.list('tok_b').some((i) => i.id === s.id)).toBe(false);
      await sm2.closeAll();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not persist records when persistRecords is disabled', async () => {
    const dir = tempDir();
    try {
      const sm = new SessionManager(stubManager(false), dir);
      const s = await sm.create({ name: 'ephemeral', owner: 'tok_a' });
      expect(existsSync(join(dir, `${s.id}.json`))).toBe(false);
      // A restarted manager finds nothing on disk.
      const sm2 = new SessionManager(stubManager(false), dir);
      expect(sm2.load()).toEqual([]);
      expect(sm2.list('tok_a')).toEqual([]);
      await sm2.closeAll();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('removes the persisted record when a live session is destroyed with deleteSaved', async () => {
    const dir = tempDir();
    try {
      const sm = new SessionManager(stubManager(), dir);
      const s = await sm.create({ name: 'doomed', owner: 'tok_a' });
      expect(existsSync(join(dir, `${s.id}.json`))).toBe(true);
      await sm.destroy(s.id, { owner: 'tok_a', deleteSaved: true });
      expect(existsSync(join(dir, `${s.id}.json`))).toBe(false);
      expect(sm.list('tok_a')).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refreshes the persisted record on pause and resume', async () => {
    const dir = tempDir();
    try {
      const sm = new SessionManager(stubManager(), dir);
      const s = await sm.create({ name: 'toggle', owner: 'tok_a' });
      sm.pause(s.id, 'tok_a');
      const doc1 = JSON.parse(readFileSync(join(dir, `${s.id}.json`), 'utf8'));
      expect(doc1.name).toBe('toggle');
      sm.resume(s.id, 'tok_a');
      const doc2 = JSON.parse(readFileSync(join(dir, `${s.id}.json`), 'utf8'));
      expect(doc2.name).toBe('toggle');
      await sm.closeAll();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
