import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConfigurationError,
  EventBus,
  InflightDeduper,
  Semaphore,
  TimeoutError,
  NavigationError,
  configFromEnv,
  getDomain,
  hammingDistance,
  isSameSite,
  normalizeText,
  normalizeUrl,
  redactHeaders,
  redactText,
  redactUrl,
  redactValue,
  resolveConfig,
  retry,
  serializeError,
  simhash,
  stringSimilarity,
  truncate,
  withTimeout,
} from '@dream_engine/core';

describe('config', () => {
  it('resolves documented defaults', () => {
    const c = resolveConfig({ runtime: { dataDir: '/tmp/x' } });
    expect(c.browser.engine).toBe('chromium');
    expect(c.security.approval.mode).toBe('deny');
    expect(c.server.host).toBe('127.0.0.1');
    expect(c.ai.enabled).toBe(false);
    expect(c.crawler.respectRobots).toBe(true);
  });
  it('rejects invalid values and unknown keys with paths', () => {
    expect(() => resolveConfig({ browser: { timeout: -1 } } as never)).toThrow(ConfigurationError);
    expect(() => resolveConfig({ browser: { nope: true } } as never)).toThrow(/nope/);
    expect(() => resolveConfig({ runtime: { mode: 'remote' } })).toThrow(/endpoint/);
    expect(() => resolveConfig({ search: { indexBackend: 'postgres' } })).toThrow(/postgresUrl is required/);
    expect(resolveConfig({ search: { indexBackend: 'postgres', postgresUrl: 'postgres://x' } }).search.indexBackend).toBe('postgres');
  });
  it('reads BASHIRWEB_* environment variables', () => {
    const env = configFromEnv({
      BASHIRWEB_HEADLESS: 'false',
      BASHIRWEB_SEARXNG_URL: 'http://localhost:8888',
      BASHIRWEB_SERVER_TOKENS: 'aaaaaaaaaaaaaaaa1,bbbbbbbbbbbbbbbb2',
      BASHIRWEB_ALLOWED_HOSTS: 'searxng, *.intranet.example',
    });
    const c = resolveConfig(env);
    expect(c.browser.headless).toBe(false);
    expect(c.search.sources[0]?.url).toBe('http://localhost:8888');
    expect(c.server.tokens).toHaveLength(2);
    expect(c.network.allowedHosts).toEqual(['searxng', '*.intranet.example']);
    expect(() => configFromEnv({ BASHIRWEB_HEADLESS: 'maybe' })).toThrow();
  });
});

describe('url & text', () => {
  it('normalizes URLs for dedupe', () => {
    expect(normalizeUrl('HTTP://Example.COM:80/a/b/?utm_source=x&b=2&a=1#frag')).toBe('http://example.com/a/b?a=1&b=2');
    expect(normalizeUrl('/x', 'https://example.com/a/')).toBe('https://example.com/x');
    expect(() => normalizeUrl('not a url')).toThrow();
    expect(getDomain('https://Sub.Example.com/x')).toBe('sub.example.com');
    // Host or subdomain relation (no public-suffix list, so siblings are not "same site").
    expect(isSameSite('https://example.com', 'https://docs.example.com')).toBe(true);
    expect(isSameSite('https://example.com', 'https://docs.example.com', false)).toBe(false);
    expect(isSameSite('https://a.example.com', 'https://b.example.com')).toBe(false);
  });
  it('normalizes and compares text', () => {
    expect(normalizeText('  Héllo,   WORLD! ')).toBe('hello world');
    expect(stringSimilarity('sign in', 'sign in')).toBe(1);
    expect(stringSimilarity('sign in', 'sing in')).toBeGreaterThan(0.6);
    expect(truncate('abcdefghij', 5).length).toBeLessThanOrEqual(5);
  });
  it('simhash places near-duplicates close together', () => {
    const a = simhash('the quick brown fox jumps over the lazy dog near the river bank today');
    const b = simhash('the quick brown fox jumps over the lazy dog near the river bank tonight');
    const c = simhash('completely unrelated text about database indexing and query planning');
    expect(hammingDistance(a, b)).toBeLessThan(hammingDistance(a, c));
  });
});

describe('redaction', () => {
  it('redacts secrets in URLs, headers, text and objects', () => {
    expect(redactUrl('https://u:p@x.com/a?token=abc&q=1')).not.toContain('abc');
    expect(redactUrl('https://u:p@x.com/a?token=abc&q=1')).not.toContain(':p@');
    expect(redactHeaders({ Authorization: 'Bearer x', Accept: 'a' })).toEqual({ Authorization: '[REDACTED]', Accept: 'a' });
    expect(redactText('Authorization: Bearer abc.def.ghi')).not.toContain('abc.def.ghi');
    expect(redactValue({ password: 'pw', nested: { apiKey: 'k', ok: 1 } })).toEqual({ password: '[REDACTED]', nested: { apiKey: '[REDACTED]', ok: 1 } });
  });
  it('redacts credentials in URLs of any scheme, readably', () => {
    expect(redactText('connect failed: postgres://bw:s3cret@db:5432/search')).toBe('connect failed: postgres://[REDACTED]:[REDACTED]@db:5432/search');
    expect(redactText('redis://:hunter2@cache:6379 and wss://u:p@h/x')).not.toMatch(/hunter2|u:p@/);
    expect(redactUrl('https://x.com/?token=abc')).toBe('https://x.com/?token=[REDACTED]');
  });
  it('getConfig() redacts tokens and URL credentials', async () => {
    const { BashirWeb } = await import('bashirweb');
    const bw = new BashirWeb({
      configFile: false,
      config: {
        runtime: { dataDir: mkdtempSync(join(tmpdir(), 'bw-cfg-')) },
        search: {
          indexBackend: 'postgres',
          postgresUrl: 'postgres://bw:s3cret@db/search',
          sources: [{ type: 'searxng', name: 's', url: 'https://u:pw@searx.example' }],
        },
        server: { tokens: ['0123456789abcdef0123'] },
      },
    });
    // Configuration only: initialize() resolves config; the Postgres index connects lazily on first use.
    await bw.initialize();
    const text = JSON.stringify(bw.getConfig());
    expect(text).not.toMatch(/s3cret|:pw@|0123456789abcdef0123/);
    expect(bw.getConfig().search.postgresUrl).toBe('postgres://[REDACTED]:[REDACTED]@db/search');
    await bw.shutdown();
  });
  it('serializes errors with redacted details', () => {
    const e = new NavigationError('failed', { details: { token: 'secret', url: 'https://x.com/?api_key=zzz' }, retryable: true });
    const s = serializeError(e);
    expect(s.code).toBe('NAVIGATION');
    expect(s.retryable).toBe(true);
    expect(JSON.stringify(s)).not.toContain('secret');
    expect(JSON.stringify(s)).not.toContain('zzz');
  });
});

describe('async utilities', () => {
  it('retries only retryable errors', async () => {
    let n = 0;
    await expect(
      retry(
        async () => {
          n++;
          throw new NavigationError('x', { retryable: true });
        },
        { attempts: 3, delay: 1 },
      ),
    ).rejects.toThrow();
    expect(n).toBe(3);
    n = 0;
    await expect(
      retry(
        async () => {
          n++;
          throw new NavigationError('x');
        },
        { attempts: 3, delay: 1 },
      ),
    ).rejects.toThrow();
    expect(n).toBe(1);
  });
  it('times out', async () => {
    await expect(withTimeout(new Promise(() => undefined), 20)).rejects.toBeInstanceOf(TimeoutError);
  });
  it('limits concurrency and dedupes inflight work', async () => {
    const sem = new Semaphore(2);
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        sem.run(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
        }),
      ),
    );
    expect(peak).toBe(2);
    const d = new InflightDeduper<number>();
    let calls = 0;
    const f = () =>
      d.run('k', async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 5));
        return 1;
      });
    await Promise.all([f(), f(), f()]);
    expect(calls).toBe(1);
  });
  it('emits typed events', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    const off = bus.on('page:closed', (p) => seen.push(p.pageId));
    bus.emit('page:closed', { pageId: 'p1' });
    off();
    bus.emit('page:closed', { pageId: 'p2' });
    expect(seen).toEqual(['p1']);
  });
});
