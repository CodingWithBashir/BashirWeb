import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('agent tools and MCP', () => {
  it('returns structured results and validation errors', async () => {
    const nav = await env.bw.agent.call('browser_navigate', { url: `${fx.url}/forms.html` });
    expect(nav.ok).toBe(true);
    expect((nav.data as { title: string }).title).toBe('Forms fixture');
    const fill = await env.bw.agent.call('browser_fill', { target: 'Email address', value: 'agent@example.com' });
    expect(fill.ok).toBe(true);
    const bad = await env.bw.agent.call('browser_click', { target: 42 });
    expect(bad.ok).toBe(false);
    expect(bad.error?.code).toBe('VALIDATION');
    const amb = await env.bw.agent.call('browser_click', { target: 'Delete' });
    expect(amb.ok).toBe(false);
    expect(amb.error?.code).toBe('AMBIGUOUS_ELEMENT');
    const shot = await env.bw.agent.call('browser_screenshot', {});
    expect(shot.attachments?.[0]?.mimeType).toBe('image/png');
  });

  it('acts on accessibility-snapshot refs and guards consequential selector clicks', async () => {
    await env.bw.agent.call('browser_navigate', { url: `${fx.url}/forms.html` });
    const snap = await env.bw.agent.call('browser_snapshot', {});
    expect(snap.ok).toBe(true);
    const yaml = (snap.data as { snapshot: string }).snapshot;
    const counterRef = /button "Increment counter" \[ref=((?:f\d+)?e\d+)\]/.exec(yaml)?.[1];
    expect(counterRef, yaml).toBeTruthy();
    const click = await env.bw.agent.call('browser_click', { ref: counterRef });
    expect(click.ok).toBe(true);
    const badRef = await env.bw.agent.call('browser_click', { ref: 'button.del' });
    expect(badRef.error?.code).toBe('VALIDATION');
    // A raw selector does not bypass the approval gate that smart clicks enforce.
    const deleteRef = /button "Delete" \[ref=((?:f\d+)?e\d+)\]/.exec(yaml)?.[1];
    expect(deleteRef).toBeTruthy();
    for (const args of [{ selector: 'button.del >> nth=0' }, { ref: deleteRef }]) {
      const guarded = await env.bw.agent.call('browser_click', args);
      expect(guarded.ok).toBe(false);
      expect(guarded.error?.code).toBe('APPROVAL_REQUIRED');
    }
  });

  it('classifies what Enter/Space would activate when browser_press has no target (regression)', async () => {
    await env.bw.agent.call('browser_navigate', { url: `${fx.url}/guard.html` });
    expect((await env.bw.agent.call('browser_click', { selector: '#amount' })).ok).toBe(true);
    const submit = await env.bw.agent.call('browser_press', { key: 'Enter' });
    expect(submit.ok).toBe(false);
    expect(submit.error?.code).toBe('APPROVAL_REQUIRED');
    // Typing keys is never gated; Enter in a harmless form is allowed.
    expect((await env.bw.agent.call('browser_press', { key: 'ArrowLeft' })).ok).toBe(true);
    expect((await env.bw.agent.call('browser_click', { selector: '#memo' })).ok).toBe(true);
    expect((await env.bw.agent.call('browser_press', { key: 'Enter' })).ok).toBe(true);
    const log = await env.bw.agent.call('browser_extract', { format: 'text', selector: '#log' });
    expect(JSON.stringify(log.data)).toContain('submitted note');
  });

  it('extracts over HTTP and crawls into the local index', async () => {
    const ex = await env.bw.agent.call('web_extract', { url: `${fx.url}/articles/wind.html`, format: 'markdown' });
    expect(ex.ok).toBe(true);
    expect((ex.data as { title: string; content: string }).content).toContain('# ');
    const json = await env.bw.agent.call('web_extract', { url: `${fx.url}/table.html`, format: 'json' });
    expect((json.data as { tables: unknown[] }).tables.length).toBeGreaterThan(0);
    const blocked = await env.bw.agent.call('web_extract', { url: `${fx.url}/private/secret.html` });
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.message).toMatch(/robots/i);

    const crawl = await env.bw.agent.call('crawl', { seeds: [`${fx.url}/`], maxDepth: 2, maxPages: 20, respectRobots: false });
    expect(crawl.ok).toBe(true);
    const report = crawl.data as { status: string; fetched: number; pages: Array<{ url: string; outcome: string }> };
    expect(report.status).toBe('completed');
    expect(report.fetched).toBeGreaterThan(2);
    // The operator config respects robots, so the agent cannot switch it off.
    expect(report.pages.some((p) => p.url.includes('/private/') && p.outcome !== 'indexed' && p.outcome !== 'fetched')).toBe(true);
    const search = await env.bw.agent.call('web_search', { query: 'turbine', mode: 'local' });
    expect((search.data as { results: unknown[] }).results.length).toBeGreaterThan(0);
  });

  it('speaks MCP over stdio-style streams', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: unknown[] = [];
    output.on('data', (chunk: Buffer) => {
      for (const l of chunk.toString().split('\n').filter(Boolean)) lines.push(JSON.parse(l));
    });
    const serving = env.bw.mcp().serve(input, output);
    const send = (m: unknown) => input.write(`${JSON.stringify(m)}\n`);
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser_navigate', arguments: { url: `${fx.url}/articles/wind.html` } } });
    send({ jsonrpc: '2.0', id: 4, method: 'nope' });
    input.end();
    await serving;
    const byId = new Map(lines.map((l) => [(l as { id: number }).id, l as Record<string, any>]));
    expect(byId.get(1)?.result.protocolVersion).toBe('2025-06-18');
    const names = byId.get(2)?.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'web_search',
        'web_extract',
        'crawl',
        'browser_navigate',
        'browser_click',
        'browser_fill',
        'browser_select',
        'browser_inspect',
        'browser_extract',
        'browser_screenshot',
        'browser_snapshot',
        'browser_download',
      ]),
    );
    expect(byId.get(3)?.result.isError).toBe(false);
    expect(byId.get(3)?.result.structuredContent.data.title).toBe('Wind Turbines and the Grid');
    expect(byId.get(4)?.error.code).toBe(-32601);
  });
});
