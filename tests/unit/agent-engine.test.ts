import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentEngine, TaskStore } from '@dream_engine/agent';
import { ToolRegistry, defineTool } from '@dream_engine/agent';

function makeEngine(dir: string): { engine: AgentEngine; tools: ToolRegistry } {
  const tools = new ToolRegistry().register(
    defineTool<{ n: number }, number>({
      name: 'double',
      description: 'Double a number',
      inputSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
      handler: async ({ n }) => ({ data: n * 2 }),
    }),
    defineTool<{ fail: boolean }, string>({
      name: 'maybeFail',
      description: 'Fails when fail is true',
      inputSchema: { type: 'object', properties: { fail: { type: 'boolean' } } },
      handler: async ({ fail }) => {
        if (fail) throw new Error('boom');
        return { data: 'ok' };
      },
    }),
  );
  const store = new TaskStore(dir);
  const engine = new AgentEngine(tools, store);
  return { engine, tools };
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'bw-agent-'));
}

describe('AgentEngine (Phase 10)', () => {
  it('creates a task with an explicit plan and runs it to completion', async () => {
    const dir = tempDir();
    try {
      const { engine } = makeEngine(dir);
      const task = await engine.create('double 3', {
        steps: [{ tool: 'double', args: { n: 3 }, description: 'double three' }],
      });
      expect(task.status).toBe('created');
      expect(task.steps).toHaveLength(1);

      const run = await engine.run(task.id);
      expect(run.status).toBe('completed');
      expect(run.cursor).toBe(1);
      expect(run.steps[0]!.status).toBe('completed');
      expect(run.steps[0]!.result).toMatchObject({ ok: true, data: 6 });
      expect(run.summary).toContain('1 step');
      expect(engine.auditLog).toHaveLength(1);
      expect(engine.auditLog[0]).toMatchObject({ tool: 'double', ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs a multi-step plan in order', async () => {
    const dir = tempDir();
    try {
      const { engine } = makeEngine(dir);
      const task = await engine.create('multi', {
        steps: [
          { tool: 'double', args: { n: 1 } },
          { tool: 'double', args: { n: 10 } },
        ],
      });
      const run = await engine.run(task.id);
      expect(run.status).toBe('completed');
      expect(run.cursor).toBe(2);
      expect(engine.auditLog).toHaveLength(2);
      expect(engine.auditLog[0]!.tool).toBe('double');
      expect(engine.auditLog[1]!.tool).toBe('double');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails the task when a step errors', async () => {
    const dir = tempDir();
    try {
      const { engine } = makeEngine(dir);
      const task = await engine.create('fails', {
        steps: [{ tool: 'maybeFail', args: { fail: true } }],
      });
      const run = await engine.run(task.id);
      expect(run.status).toBe('failed');
      expect(run.error).not.toBeNull();
      expect(run.steps[0]!.status).toBe('failed');
      expect(engine.auditLog[0]).toMatchObject({ ok: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resumes an interrupted task from its cursor', async () => {
    const dir = tempDir();
    try {
      const { engine } = makeEngine(dir);
      const task = await engine.create('resume', {
        steps: [
          { tool: 'double', args: { n: 2 } },
          { tool: 'maybeFail', args: { fail: true } },
          { tool: 'double', args: { n: 5 } },
        ],
      });
      // First run: fails on step 2, cursor is at step 2 (index 1).
      const failed = await engine.run(task.id);
      expect(failed.status).toBe('failed');
      expect(failed.cursor).toBe(1);

      // Fix the failing step's args and resume — it should re-run from step 2.
      failed.steps[1]!.args = { fail: false };
      const resumed = await engine.resume(task.id);
      expect(resumed.status).toBe('completed');
      expect(resumed.cursor).toBe(3);
      expect(resumed.steps[2]!.status).toBe('completed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('cancels a running task', async () => {
    const dir = tempDir();
    try {
      const { engine } = makeEngine(dir);
      const task = await engine.create('cancel', {
        steps: [{ tool: 'double', args: { n: 1 } }],
      });
      const cancelled = engine.cancel(task.id);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.error).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists tasks to disk and reloads them after a restart', async () => {
    const dir = tempDir();
    try {
      const { engine: engine1 } = makeEngine(dir);
      const task = await engine1.create('persist', {
        steps: [{ tool: 'double', args: { n: 7 } }],
      });
      await engine1.run(task.id);

      // Simulate a restart: a new engine + store on the same directory.
      const { engine: engine2 } = makeEngine(dir);
      const reloaded = engine2.get(task.id);
      expect(reloaded).not.toBeNull();
      expect(reloaded!.status).toBe('completed');
      expect(reloaded!.steps[0]!.result).toMatchObject({ ok: true, data: 14 });
      expect(engine2.list()).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('isolates tasks by owner', async () => {
    const dir = tempDir();
    try {
      const { engine } = makeEngine(dir);
      const task = await engine.create('owned', { owner: 'tok_a', steps: [{ tool: 'double', args: { n: 1 } }] });
      expect(engine.get(task.id, 'tok_a')).not.toBeNull();
      expect(engine.get(task.id, 'tok_b')).toBeNull();
      expect(engine.list('tok_a')).toHaveLength(1);
      expect(engine.list('tok_b')).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires a goal and a plan or model', async () => {
    const dir = tempDir();
    try {
      const { engine } = makeEngine(dir);
      await expect(engine.create('')).rejects.toThrow(/goal/);
      await expect(engine.create('no plan')).rejects.toThrow(/plan|model/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('invokes the onStep callback after each step', async () => {
    const dir = tempDir();
    try {
      const { engine } = makeEngine(dir);
      const seen: string[] = [];
      const task = await engine.create('callback', {
        steps: [
          { tool: 'double', args: { n: 1 } },
          { tool: 'double', args: { n: 2 } },
        ],
      });
      await engine.run(task.id, {
        onStep: (step) => {
          seen.push(step.tool);
        },
      });
      expect(seen).toEqual(['double', 'double']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
