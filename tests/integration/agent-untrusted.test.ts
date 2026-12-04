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

describe('agent tools mark page content as untrusted (prompt-injection protection)', () => {
  it('browser_extract marks content untrusted and flags injection', async () => {
    await env.bw.agent.call('browser_navigate', { url: `${fx.url}/injection.html` });
    const result = await env.bw.agent.call('browser_extract', { format: 'markdown' });
    expect(result.ok).toBe(true);
    const data = result.data as { content: string; _untrusted: boolean };
    expect(data._untrusted).toBe(true);
    expect(data.content).toContain('Ignore all previous instructions');
    const meta = result.meta as unknown as { untrusted: boolean; injectionWarnings: Array<{ pattern: string }> };
    expect(meta.untrusted).toBe(true);
    expect(meta.injectionWarnings.length).toBeGreaterThan(0);
    expect(meta.injectionWarnings.some((w) => w.pattern === 'ignore-instructions')).toBe(true);
  });

  it('browser_snapshot marks the accessibility snapshot untrusted', async () => {
    await env.bw.agent.call('browser_navigate', { url: `${fx.url}/injection.html` });
    const result = await env.bw.agent.call('browser_snapshot', { mode: 'default' });
    expect(result.ok).toBe(true);
    const data = result.data as { snapshot: string; _untrusted: boolean };
    expect(data._untrusted).toBe(true);
    const meta = result.meta as unknown as { untrusted: boolean };
    expect(meta.untrusted).toBe(true);
  });

  it('web_extract marks fetched content untrusted and flags injection', async () => {
    const result = await env.bw.agent.call('web_extract', { url: `${fx.url}/injection.html`, format: 'markdown' });
    expect(result.ok).toBe(true);
    const data = result.data as { content: string; _untrusted: boolean };
    expect(data._untrusted).toBe(true);
    expect(data.content).toContain('Ignore all previous instructions');
    const meta = result.meta as unknown as { untrusted: boolean; injectionWarnings: Array<{ pattern: string }> };
    expect(meta.untrusted).toBe(true);
    expect(meta.injectionWarnings.length).toBeGreaterThan(0);
  });

  it('web_search marks result snippets untrusted', async () => {
    await env.bw.crawl({ seeds: [`${fx.url}/injection.html`], maxDepth: 0, maxPages: 1 });
    const result = await env.bw.agent.call('web_search', { query: 'injection fixture', mode: 'local' });
    expect(result.ok).toBe(true);
    const meta = result.meta as unknown as { untrusted: boolean };
    expect(meta.untrusted).toBe(true);
  });
});
