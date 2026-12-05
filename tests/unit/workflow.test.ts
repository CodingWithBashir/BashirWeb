import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EventBus, InteractionError } from '@dream_engine/core';
import { ApprovalManager } from '@dream_engine/security';
import { WorkflowEngine, interpolate, validateWorkflow, type ActionStep, type WorkflowHost } from '@dream_engine/workflow';

/** Scripted host used to test the engine's control flow deterministically (not a browser). */
function scriptedHost(behaviour: (step: ActionStep, calls: ActionStep[]) => unknown = () => undefined) {
  const calls: ActionStep[] = [];
  const host: WorkflowHost = {
    async execute(step) {
      calls.push(step);
      return behaviour(step, calls);
    },
    async evaluate(c) {
      return c.textContains === 'yes';
    },
  };
  return { host, calls };
}

const engine = (mode: 'deny' | 'allow' = 'deny') =>
  new WorkflowEngine({ directory: mkdtempSync(join(tmpdir(), 'wf-')), events: new EventBus(), approvals: new ApprovalManager(mode) });

describe('validation', () => {
  it('reports precise issues', () => {
    const r = validateWorkflow({
      name: '',
      steps: [
        { type: 'click' },
        { type: 'warp' },
        { type: 'upload', selector: '#f', files: 'a' },
        { type: 'if', condition: {}, then: [{ type: 'checkpoint' }] },
      ],
    });
    const msgs = r.issues.map((i) => `${i.path}: ${i.message}`);
    expect(r.valid).toBe(false);
    expect(msgs.some((m) => m.startsWith('name'))).toBe(true);
    expect(msgs.some((m) => m.includes('click requires target or selector'))).toBe(true);
    expect(msgs.some((m) => m.includes('unknown step type'))).toBe(true);
    expect(msgs.some((m) => m.includes('permissions.uploads'))).toBe(true);
    expect(msgs.some((m) => m.includes('only allowed at the top level'))).toBe(true);
  });
});

describe('interpolation', () => {
  it('substitutes variables and keeps types for whole-value placeholders', () => {
    const scope = { inputs: { n: 3, name: 'A' }, vars: {}, steps: {} };
    expect(interpolate('{{inputs.n}}', scope)).toBe(3);
    expect(interpolate('Hi {{ inputs.name }}', scope)).toBe('Hi A');
    expect(() => interpolate('{{inputs.missing}}', scope)).toThrow(/Unresolved/);
    expect(() => interpolate('{{inputs.__proto__}}', scope)).toThrow();
  });
});

describe('engine', () => {
  it('executes control flow, retries transient failures and records history', async () => {
    const { host, calls } = scriptedHost((step, all) => {
      if (step.type === 'hover' && all.filter((c) => c.type === 'hover').length < 2) throw new InteractionError('flaky', { retryable: true });
      return step.type === 'extract' ? 'text' : undefined;
    });
    const e = engine();
    const r = await e.run(
      {
        name: 'flow',
        steps: [
          { type: 'navigate', url: 'https://example.com' },
          {
            type: 'if',
            condition: { textContains: 'yes' },
            then: [{ type: 'set', variable: 'branch', value: 'then' }],
            else: [{ type: 'set', variable: 'branch', value: 'else' }],
          },
          { type: 'repeat', times: 3, steps: [{ type: 'scroll', by: { y: 100 } }] },
          { type: 'hover', selector: '#x', retry: { attempts: 3, delay: 1 } },
          { type: 'extract', format: 'text', saveAs: 'out' },
        ],
      },
      host,
    );
    expect(r.status).toBe('completed');
    expect(r.vars).toMatchObject({ branch: 'then', out: 'text' });
    expect(calls.filter((c) => c.type === 'scroll')).toHaveLength(3);
    expect(r.steps.find((s) => s.type === 'hover')?.attempts).toBe(2);
    expect(e.history()[0]?.status).toBe('completed');
  });

  it('enforces allowedDomains and approvals for marked steps', async () => {
    const { host } = scriptedHost();
    const blocked = await engine().run(
      { name: 'nav', permissions: { allowedDomains: ['example.com'] }, steps: [{ type: 'navigate', url: 'https://evil.test/' }] },
      host,
    );
    expect(blocked.error?.message).toContain('allowedDomains');
    const ok = await engine().run(
      { name: 'nav', permissions: { allowedDomains: ['example.com'] }, steps: [{ type: 'navigate', url: 'https://docs.example.com/' }] },
      host,
    );
    expect(ok.status).toBe('completed');
    const needsApproval = await engine('deny').run({ name: 'a', steps: [{ type: 'click', selector: '#go', requireApproval: true }] }, host);
    expect(needsApproval.error?.code).toBe('APPROVAL_REQUIRED');
    const approved = await engine('allow').run({ name: 'a', steps: [{ type: 'click', selector: '#go', requireApproval: true }] }, host);
    expect(approved.status).toBe('completed');
  });

  it('does not repeat a retry block after a consequential action completed', async () => {
    const { host, calls } = scriptedHost((step) => {
      if (step.type === 'wait') throw new InteractionError('later failure', { retryable: true });
    });
    const r = await engine().run(
      {
        name: 'r',
        steps: [
          {
            type: 'retry',
            attempts: 3,
            steps: [
              { type: 'click', target: 'Place order' },
              { type: 'wait', time: 1 },
            ],
          },
        ],
      },
      host,
    );
    expect(r.status).toBe('failed');
    expect(calls.filter((c) => c.type === 'click')).toHaveLength(1);
  });

  it('continues on error when asked and validates inputs', async () => {
    const { host } = scriptedHost((step) => {
      if (step.type === 'hover') throw new InteractionError('nope');
    });
    const e = engine();
    const r = await e.run(
      {
        name: 'c',
        steps: [
          { type: 'hover', selector: '#a', continueOnError: true },
          { type: 'log', message: 'after' },
        ],
      },
      host,
    );
    expect(r.status).toBe('completed');
    expect(r.steps[0]?.status).toBe('failed');
    const def = { name: 'i', inputs: { n: { type: 'number' as const, required: true } }, steps: [{ type: 'log' as const, message: '{{inputs.n}}' }] };
    expect(() => e.start(def, host)).toThrow(/Missing required input/);
    expect(() => e.start(def, host, { inputs: { n: 'abc' } })).toThrow(/must be a number/);
    expect((await e.run(def, host, { inputs: { n: '5' } })).inputs['n']).toBe(5);
  });
});
