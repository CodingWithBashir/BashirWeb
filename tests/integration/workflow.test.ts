import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkflowDefinition } from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;

beforeAll(async () => {
  fx = await startFixtureServer();
  env = await createTestBw();
});

afterAll(async () => {
  await env?.cleanup();
  await fx?.close();
});

describe('workflows in a real browser', () => {
  it('runs a multi-step workflow with inputs, conditions, loops and extraction', async () => {
    const def: WorkflowDefinition = {
      id: 'profile-flow',
      name: 'Fill profile',
      inputs: { name: { type: 'string', required: true }, secret: { type: 'string', sensitive: true, default: 's3cr3t-value' } },
      steps: [
        { type: 'navigate', url: `${fx.url}/forms.html` },
        { type: 'fill', target: 'Full name', value: '{{inputs.name}}' },
        { type: 'fill', target: 'Password', value: '{{inputs.secret}}', sensitive: true },
        { type: 'select', target: 'Country', value: 'Rwanda' },
        { type: 'repeat', times: 3, steps: [{ type: 'click', target: 'Increment counter' }] },
        { type: 'verify', condition: { textContains: 'Account forms' } },
        {
          type: 'if',
          condition: { exists: { selector: '#counter' } },
          then: [{ type: 'set', variable: 'hasCounter', value: true }],
          else: [{ type: 'set', variable: 'hasCounter', value: false }],
        },
        { id: 'count', type: 'extract', selector: '#clicks', format: 'text', saveAs: 'clicks' },
        { type: 'log', message: 'clicked {{vars.clicks}} times with {{inputs.secret}}' },
        { type: 'screenshot', path: 'profile.png' },
      ],
    };
    expect(env.bw.workflows.validate(def).valid).toBe(true);
    const record = await env.bw.workflows.run(def, { inputs: { name: 'Amina' } });
    expect(record.error).toBeNull();
    expect(record.status).toBe('completed');
    expect(record.vars['hasCounter']).toBe(true);
    expect(String(record.vars['clicks']).trim()).toBe('3');
    const stored = env.bw.workflows.getRun(record.runId)!;
    expect(JSON.stringify(stored)).not.toContain('s3cr3t-value');
    expect(stored.logs.some((l) => l.message.includes('clicked 3 times with [REDACTED]'))).toBe(true);
  });

  it('stops consequential steps without approval and never retries them', async () => {
    const record = await env.bw.workflows.run({
      name: 'Order',
      steps: [
        { type: 'navigate', url: `${fx.url}/forms.html` },
        { type: 'click', target: 'Place order', retry: { attempts: 3 } },
      ],
    });
    expect(record.status).toBe('failed');
    expect(record.error?.code).toBe('APPROVAL_REQUIRED');
    expect(record.steps.at(-1)?.attempts).toBe(1);
  });

  it('classifies the real element behind selector steps (regression: CSS selectors bypassed approval)', async () => {
    const denied = await env.bw.workflows.run({
      name: 'Selector wipe',
      steps: [
        { type: 'navigate', url: `${fx.url}/guard.html` },
        { type: 'click', selector: '#wipe' },
      ],
    });
    expect(denied.status).toBe('failed');
    expect(denied.error?.code).toBe('APPROVAL_REQUIRED');
    const enter = await env.bw.workflows.run({
      name: 'Enter submits a transfer',
      steps: [
        { type: 'navigate', url: `${fx.url}/guard.html` },
        { type: 'press', selector: '#amount', key: 'Enter' },
      ],
    });
    expect(enter.error?.code).toBe('APPROVAL_REQUIRED');
    // A step the developer marked requireApproval is approved once by the engine, not asked twice.
    const approvals = env.bw.local.approvals;
    approvals.grant('*', 1);
    const before = approvals.history.length;
    const approved = await env.bw.workflows.run({
      name: 'Approved wipe',
      steps: [
        { type: 'navigate', url: `${fx.url}/guard.html` },
        { type: 'click', selector: '#wipe', requireApproval: true },
        { type: 'extract', selector: '#log', format: 'text', saveAs: 'log' },
      ],
    });
    expect(approved.status, approved.error?.message).toBe('completed');
    expect(approvals.history.length - before).toBe(1);
    expect(String(approved.vars['log'])).toContain('wiped');
  });

  it('times out, can be cancelled, and resumes from a checkpoint', async () => {
    const def: WorkflowDefinition = {
      id: 'resumable',
      name: 'Resumable',
      inputs: { fail: { type: 'boolean', default: true } },
      steps: [
        { type: 'navigate', url: `${fx.url}/forms.html` },
        { type: 'fill', target: 'Full name', value: 'Before checkpoint' },
        { type: 'set', variable: 'phase', value: 'one' },
        { type: 'checkpoint', name: 'after-fill' },
        { type: 'verify', condition: { variable: { path: 'inputs.fail', equals: false } }, message: 'forced failure' },
        { type: 'click', target: 'Increment counter' },
      ],
    };
    env.bw.workflows.save(def);
    const first = await env.bw.workflows.run('resumable');
    expect(first.status).toBe('failed');
    expect(first.checkpoints.at(-1)?.name).toBe('after-fill');
    const resumed = await env.bw.workflows.resume(first.runId, { inputs: { fail: false } });
    const r2 = await resumed.done;
    expect(r2.status).toBe('completed');
    expect(r2.resumedFrom).toBe(first.runId);
    expect(r2.vars['phase']).toBe('one');
    expect(r2.steps.map((s) => s.type)).toEqual(['verify', 'click']);

    const slow = await env.bw.workflows.run({ name: 'slow', timeout: 800, steps: [{ type: 'wait', time: 5000 }] });
    expect(slow.status).toBe('timeout');

    const run = await env.bw.workflows.start({ name: 'cancel me', steps: [{ type: 'wait', time: 10_000 }] });
    setTimeout(() => run.cancel(), 200);
    expect((await run.done).status).toBe('cancelled');
  });

  it('versions, exports and imports workflows; rejects runaway loops', async () => {
    const v1 = env.bw.workflows.save({ id: 'ver', name: 'Versioned', steps: [{ type: 'log', message: 'a' }] });
    const v2 = env.bw.workflows.save({ id: 'ver', name: 'Versioned', steps: [{ type: 'log', message: 'b' }] });
    expect([v1.version, v2.version]).toEqual([1, 2]);
    expect(env.bw.workflows.get('ver', 1)?.steps[0]).toEqual({ type: 'log', message: 'a' });
    const json = env.bw.workflows.export('ver');
    env.bw.workflows.delete('ver');
    expect(env.bw.workflows.import(json).id).toBe('ver');
    const invalid = env.bw.workflows.validate({ name: 'loop', steps: [{ type: 'repeat', while: { textContains: 'x' }, steps: [] }] });
    expect(invalid.valid).toBe(false);
    expect(invalid.issues.some((i) => i.message.includes('maxIterations'))).toBe(true);
    const capped = await env.bw.workflows.run({ name: 'cap', maxSteps: 10, steps: [{ type: 'repeat', times: 50, steps: [{ type: 'log', message: 'x' }] }] });
    expect(capped.status).toBe('failed');
    expect(capped.error?.message).toContain('maxSteps');
  });
});
