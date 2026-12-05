import { describe, expect, it } from 'vitest';
import { ToolRegistry, defineTool, validateJsonSchema, McpServer, ResourceRegistry, PromptRegistry } from '@dream_engine/agent';
import { JobQueue, RateLimiter, authenticate, isLoopbackHost, statusFor } from '@dream_engine/server';
import { AmbiguousElementError, RuntimeError, SecurityError, ValidationError } from '@dream_engine/core';
import { RemoteClient, deserializeError } from 'bashirweb';

describe('agent tools', () => {
  const registry = new ToolRegistry().register(
    defineTool<{ n: number }>({
      name: 'double',
      description: 'Doubles a number',
      inputSchema: { type: 'object', properties: { n: { type: 'integer', minimum: 0 } }, required: ['n'], additionalProperties: false },
      async handler(args) {
        if (args.n === 13) throw new AmbiguousElementError('unlucky');
        return { data: args.n * 2 };
      },
    }),
  );
  it('validates JSON-schema input', () => {
    expect(validateJsonSchema({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }, {})).toEqual(['a: is required']);
    expect(validateJsonSchema({ type: 'array', items: { type: 'number' } }, [1, 'x'])).toHaveLength(1);
    expect(validateJsonSchema({ type: 'array', minItems: 1 }, [])).toEqual(['(root): at least 1 items']);
  });
  it('always returns structured results', async () => {
    expect(await registry.call('double', { n: 4 })).toMatchObject({ ok: true, data: 8, error: null });
    expect((await registry.call('double', { n: -1 })).error?.code).toBe('VALIDATION');
    expect((await registry.call('double', { n: 1, extra: 1 })).ok).toBe(false);
    expect((await registry.call('double', { n: 13 })).error?.code).toBe('AMBIGUOUS_ELEMENT');
    expect((await registry.call('missing', {})).ok).toBe(false);
  });
  it('implements the MCP handshake and tool calls', async () => {
    const mcp = new McpServer(registry);
    expect(await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'double', arguments: { n: 1 } } })).toMatchObject({
      error: { code: -32002 },
    });
    const init = await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
    expect((init as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2025-06-18');
    const call = await mcp.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'double', arguments: { n: 21 } } });
    expect((call as { result: { structuredContent: { data: number } } }).result!.structuredContent.data).toBe(42);
    expect(await mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(await mcp.handle({ nope: true })).toMatchObject({ error: { code: -32600 } });
  });

  it('serves MCP resources and prompts', async () => {
    const resources = new ResourceRegistry()
      .register({ uri: 'bashirweb://version', name: 'version', mimeType: 'text/markdown' }, () => ({
        uri: 'bashirweb://version',
        mimeType: 'text/markdown',
        text: 'v1.0',
      }))
      .register({ uri: 'bashirweb://stats', name: 'stats', mimeType: 'application/json' }, () => ({
        uri: 'bashirweb://stats',
        mimeType: 'application/json',
        text: '{}',
      }));
    const prompts = new PromptRegistry()
      .register({ name: 'summarize', description: 'Summarise a topic.', arguments: [{ name: 'topic', required: true }] }, (args) => [
        { role: 'user', content: { type: 'text', text: 'Summarise ' + args.topic } },
      ])
      .register(
        {
          name: 'compare',
          description: 'Compare two topics.',
          arguments: [
            { name: 'a', required: true },
            { name: 'b', required: true },
          ],
        },
        (args) => [{ role: 'user', content: { type: 'text', text: 'Compare ' + args.a + ' and ' + args.b } }],
      );
    const mcp = new McpServer(registry, { resources, prompts });

    const init = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const caps = (init as { result: { capabilities: Record<string, unknown> } }).result.capabilities;
    expect(caps.resources).toEqual({ listChanged: false });
    expect(caps.prompts).toEqual({ listChanged: false });

    const rl = await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'resources/list' });
    expect((rl as { result: { resources: unknown[] } }).result.resources).toHaveLength(2);

    const rr = await mcp.handle({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'bashirweb://version' } });
    expect((rr as { result: { contents: Array<{ text: string }> } }).result!.contents[0]!.text).toBe('v1.0');

    const unknown = await mcp.handle({ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'bashirweb://nope' } });
    expect(unknown).toMatchObject({ error: { code: -32602 } });

    const pl = await mcp.handle({ jsonrpc: '2.0', id: 5, method: 'prompts/list' });
    expect((pl as { result: { prompts: unknown[] } }).result.prompts).toHaveLength(2);

    const pg = await mcp.handle({ jsonrpc: '2.0', id: 6, method: 'prompts/get', params: { name: 'summarize', arguments: { topic: 'solar' } } });
    expect((pg as { result: { messages: Array<{ content: { text: string } }> } }).result!.messages[0]!.content.text).toBe('Summarise solar');

    const pg2 = await mcp.handle({ jsonrpc: '2.0', id: 7, method: 'prompts/get', params: { name: 'compare', arguments: { a: 'x', b: 'y' } } });
    expect((pg2 as { result: { messages: Array<{ content: { text: string } }> } }).result!.messages[0]!.content.text).toBe('Compare x and y');

    const pgu = await mcp.handle({ jsonrpc: '2.0', id: 8, method: 'prompts/get', params: { name: 'missing' } });
    expect(pgu).toMatchObject({ error: { code: -32602 } });
  });

  it('enforces auth tokens on tool, resource and prompt calls', async () => {
    const resources = new ResourceRegistry().register({ uri: 'bashirweb://x', name: 'x', mimeType: 'text/plain' }, () => ({
      uri: 'bashirweb://x',
      mimeType: 'text/plain',
      text: 'ok',
    }));
    const prompts = new PromptRegistry().register({ name: 'p', description: 'p' }, () => [{ role: 'user', content: { type: 'text', text: 'hi' } }]);
    const mcp = new McpServer(registry, { resources, prompts, authToken: 'secret' });

    // initialize and notifications are not gated by auth.
    expect(await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).toMatchObject({ result: { protocolVersion: '2025-06-18' } });
    expect(await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'ping' })).toMatchObject({ result: {} });
    // lists are not gated either (they reveal only metadata).
    expect(await mcp.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).toMatchObject({ result: { tools: expect.any(Array) } });
    expect(await mcp.handle({ jsonrpc: '2.0', id: 4, method: 'resources/list' })).toMatchObject({ result: { resources: expect.any(Array) } });
    expect(await mcp.handle({ jsonrpc: '2.0', id: 5, method: 'prompts/list' })).toMatchObject({ result: { prompts: expect.any(Array) } });

    // calls without a token are rejected.
    expect(await mcp.handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'double', arguments: { n: 2 } } })).toMatchObject({
      error: { code: -32001 },
    });
    expect(await mcp.handle({ jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri: 'bashirweb://x' } })).toMatchObject({ error: { code: -32001 } });
    expect(await mcp.handle({ jsonrpc: '2.0', id: 8, method: 'prompts/get', params: { name: 'p' } })).toMatchObject({ error: { code: -32001 } });

    // calls with the wrong token are rejected.
    expect(
      await mcp.handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'double', arguments: { n: 2 }, authToken: 'wrong' } }),
    ).toMatchObject({ error: { code: -32001 } });

    // calls with the correct token succeed.
    const call = await mcp.handle({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'double', arguments: { n: 2 }, authToken: 'secret' } });
    expect((call as { result: { structuredContent: { data: number } } }).result.structuredContent.data).toBe(4);
    const rr = await mcp.handle({ jsonrpc: '2.0', id: 11, method: 'resources/read', params: { uri: 'bashirweb://x', authToken: 'secret' } });
    expect((rr as { result: { contents: Array<{ text: string }> } }).result!.contents[0]!.text).toBe('ok');
    const pg = await mcp.handle({ jsonrpc: '2.0', id: 12, method: 'prompts/get', params: { name: 'p', authToken: 'secret' } });
    expect((pg as { result: { messages: Array<{ content: { text: string } }> } }).result!.messages[0]!.content.text).toBe('hi');
  });
});

describe('server primitives', () => {
  it('authenticates bearer tokens in constant time with stable owners', () => {
    const tokens = ['token-aaaaaaaaaaaaaaaa', 'token-bbbbbbbbbbbbbbbb'];
    const a = authenticate('Bearer token-aaaaaaaaaaaaaaaa', tokens);
    expect(a).toMatch(/^tok_[0-9a-f]{16}$/);
    expect(authenticate('Bearer token-aaaaaaaaaaaaaaaa', tokens)).toBe(a);
    expect(authenticate('Bearer nope', tokens)).toBeNull();
    expect(authenticate(undefined, tokens)).toBeNull();
  });
  it('rate limits with a sliding window', () => {
    const rl = new RateLimiter(1000, 2);
    expect(rl.check('k', 0).allowed).toBe(true);
    expect(rl.check('k', 10).allowed).toBe(true);
    expect(rl.check('k', 20).allowed).toBe(false);
    expect(rl.check('k', 1011).allowed).toBe(true);
    expect(rl.check('other', 20).allowed).toBe(true);
  });
  it('maps error codes to HTTP statuses and detects loopback hosts', () => {
    expect(statusFor(new ValidationError('x'))).toBe(400);
    expect(statusFor(new AmbiguousElementError('x'))).toBe(409);
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
  });
  it('queues jobs with bounded concurrency, quotas and cancellation', async () => {
    const q = new JobQueue({ concurrency: 1, maxJobsPerOwner: 2 });
    let running = 0;
    let peak = 0;
    const handler = async ({ signal }: { signal: AbortSignal }) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r, j) => {
        const t = setTimeout(r, 30);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          j(new Error('aborted'));
        });
      });
      running--;
      return 'ok';
    };
    const a = q.enqueue('o', 't', handler);
    const b = q.enqueue('o', 't', handler);
    expect(() => q.enqueue('o', 't', handler)).toThrow(/quota/);
    expect(q.cancel(b.id, 'someone-else')).toBe(false);
    expect(q.cancel(b.id, 'o')).toBe(true);
    expect((await q.wait(a.id))!.status).toBe('completed');
    expect(q.get(b.id)?.status).toBe('cancelled');
    expect(peak).toBe(1);
    await q.close();
  });
});

describe('remote client', () => {
  it('rebuilds typed errors from server payloads', () => {
    const amb = deserializeError(
      { name: 'AmbiguousElementError', code: 'AMBIGUOUS_ELEMENT', message: '2 elements match', retryable: false, details: { candidates: [1, 2] } },
      409,
    );
    expect(amb).toBeInstanceOf(AmbiguousElementError);
    expect(amb.code).toBe('AMBIGUOUS_ELEMENT');
    expect(amb.details['candidates']).toEqual([1, 2]);
    const sec = deserializeError({ name: 'SecurityError', code: 'SECURITY', message: 'blocked', retryable: false, hint: 'allowlist it' }, 403);
    expect(sec).toBeInstanceOf(SecurityError);
    expect(sec.hint).toBe('allowlist it');
    // Unknown codes and empty bodies degrade to RuntimeError, retryable only for 5xx.
    expect(deserializeError({ name: 'X', code: 'NOPE' as never, message: 'm', retryable: true }, 500)).toBeInstanceOf(RuntimeError);
    expect(deserializeError(undefined, 503).retryable).toBe(true);
    expect(deserializeError(undefined, 404).retryable).toBe(false);
  });

  it('refuses to send tokens over plain HTTP to non-local endpoints', () => {
    expect(() => new RemoteClient('http://api.example.com', 'tok')).toThrow(/plain HTTP/);
    expect(() => new RemoteClient('ftp://x', undefined)).toThrow(/http\(s\)/);
    expect(() => new RemoteClient('http://127.0.0.1:7070', 'tok')).not.toThrow();
    expect(() => new RemoteClient('https://api.example.com', 'tok')).not.toThrow();
  });
});
