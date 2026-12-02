import { describe, expect, it } from 'vitest';
import { ToolRegistry, defineTool, validateJsonSchema, McpServer } from '@bashirweb/agent';
import { JobQueue, RateLimiter, authenticate, isLoopbackHost, statusFor } from '@bashirweb/server';
import { AmbiguousElementError, RuntimeError, SecurityError, ValidationError } from '@bashirweb/core';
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
    expect((call as { result: { structuredContent: { data: number } } }).result.structuredContent.data).toBe(42);
    expect(await mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(await mcp.handle({ nope: true })).toMatchObject({ error: { code: -32600 } });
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
