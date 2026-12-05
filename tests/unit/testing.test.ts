import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  beginFile,
  collectFile,
  createTestInfo,
  expect as bwExpect,
  createFixturePool,
  discoverFiles,
  effectiveTimeout,
  test,
  type TestCase,
  type TestInfo,
} from '@dream_engine/testing';

/** Registers a fixture map with two scoped fixtures for pool tests. */
function twoScopedFixtures() {
  return {
    worker: [
      'worker',
      async (_d: Record<string, unknown>, use: (v: string) => Promise<void>) => {
        await use('worker-value');
      },
    ],
    test: async (_d: Record<string, unknown>, use: (v: number) => Promise<void>) => {
      await use(42);
    },
  };
}

describe('registry', () => {
  it('collects tests registered through the base API', () => {
    const file = join(tmpdir(), 'a.test.ts');
    beginFile(file);
    test('one', () => undefined);
    test('two', () => undefined);
    const suites = collectFile();
    expect(suites).toHaveLength(1);
    const titles = suites[0]!.tests.map((t) => t.title);
    expect(titles).toEqual(['one', 'two']);
  });

  it('builds full titles from nested describe blocks', async () => {
    const file = join(tmpdir(), 'b.test.ts');
    beginFile(file);
    test.describe('outer', () => {
      test.describe('inner', () => {
        test('deep', () => undefined);
      });
    });
    const [root] = collectFile();
    const outer = root!.children[0]!;
    const inner = outer.children[0]!;
    expect(inner.tests[0]!.title).toBe('outer › inner › deep');
  });

  it('applies skip/fixme/fail/only annotations', async () => {
    const file = join(tmpdir(), 'c.test.ts');
    beginFile(file);
    test('plain', () => undefined);
    test.skip('skipped', () => undefined);
    test.fixme('fixme', () => undefined);
    test.fail('failing', () => undefined);
    test.only('only-one', () => undefined);
    const [suite] = collectFile();
    const byTitle = new Map(suite!.tests.map((t) => [t.title, t]));
    expect(byTitle.get('plain')!.annotations).toEqual({});
    expect(byTitle.get('skipped')!.annotations.skip).toBe(true);
    expect(byTitle.get('fixme')!.annotations.fixme).toBe(true);
    expect(byTitle.get('failing')!.annotations.fail).toBe(true);
    expect(byTitle.get('only-one')!.annotations.only).toBe(true);
  });

  it('applies hooks to the current suite', async () => {
    const file = join(tmpdir(), 'd.test.ts');
    beginFile(file);
    test.describe('with hooks', () => {
      test.beforeAll(() => undefined);
      test.beforeEach(() => undefined);
      test.afterAll(() => undefined);
      test.afterEach(() => undefined);
      test('hooked', () => undefined);
    });
    const [root] = collectFile();
    const suite = root!.children[0]!;
    expect(suite.hooks.beforeAll).toHaveLength(1);
    expect(suite.hooks.beforeEach).toHaveLength(1);
    expect(suite.hooks.afterAll).toHaveLength(1);
    expect(suite.hooks.afterEach).toHaveLength(1);
  });

  it('extend merges fixture maps', async () => {
    const file = join(tmpdir(), 'e.test.ts');
    beginFile(file);
    const api = test.extend({ a: async (_d: Record<string, unknown>, use: (v: number) => Promise<void>) => use(1) });
    const api2 = api.extend({ b: async (_d: Record<string, unknown>, use: (v: number) => Promise<void>) => use(2) });
    expect(Object.keys(api2.fixtures).sort()).toEqual(['a', 'b']);
    collectFile();
  });

  it('createTestInfo provides a working TestInfo', () => {
    const suite: TestCase['suite'] = {
      title: '',
      file: 'f.test.ts',
      parent: null,
      children: [],
      tests: [],
      hooks: {},
      annotations: {},
      use: {},
    };
    const case_: TestCase = {
      title: 'info test',
      file: 'f.test.ts',
      suite,
      body: () => undefined,
      options: {},
      annotations: {},
    };
    const info = createTestInfo(case_, 'default', 5000, ['smoke']);
    expect(info.title).toBe('info test');
    expect(info.project).toBe('default');
    expect(info.tags).toEqual(['smoke']);
    info.skip('reason');
    expect(info.status).toBe('skipped');
    info.setTimeout(9000);
    expect(info.timeout).toBe(9000);
  });
});

describe('expect', () => {
  it('passes and fails generic matchers', () => {
    expect(bwExpect(1).toBe(1)).toBeUndefined();
    expect(() => bwExpect(1).toBe(2)).toThrow();
    expect(bwExpect({ a: 1 }).toEqual({ a: 1 })).toBeUndefined();
    expect(() => bwExpect({ a: 1 }).toEqual({ a: 2 })).toThrow();
    expect(bwExpect('hello world').toContain('world')).toBeUndefined();
    expect(bwExpect('hello').toMatch(/ell/)).toBeUndefined();
    expect(() => bwExpect('hello').toMatch(/xyz/)).toThrow();
  });

  it('negates with .not', () => {
    expect(bwExpect(1).not.toBe(2)).toBeUndefined();
    expect(() => bwExpect(1).not.toBe(1)).toThrow();
  });

  it('supports toThrow with message matching', () => {
    const throws = () => {
      throw new Error('boom happened');
    };
    expect(bwExpect(throws).toThrow('boom')).toBeUndefined();
    expect(bwExpect(throws).toThrow(/happened/)).toBeUndefined();
    expect(() => bwExpect(() => undefined).toThrow()).toThrow();
  });

  it('deepEqual distinguishes arrays and objects', () => {
    expect(bwExpect([1, 2]).toEqual([1, 2])).toBeUndefined();
    expect(() => bwExpect([1, 2]).toEqual([2, 1])).toThrow();
    expect(bwExpect({ a: [1] }).toEqual({ a: [1] })).toBeUndefined();
    expect(() => bwExpect({ a: [1] }).toEqual({ a: [2] })).toThrow();
  });
});

describe('fixtures', () => {
  it('resolves test-scoped and worker-scoped fixtures', async () => {
    const workerShared = new Map<
      string,
      { scope: 'test' | 'worker'; fn: never; value: unknown; provided: boolean; teardownPromise?: Promise<void>; name: string }
    >();
    const pool = createFixturePool(twoScopedFixtures(), workerShared);
    const w = await pool.resolve<string>('worker');
    const t = await pool.resolve<number>('test');
    expect(w).toBe('worker-value');
    expect(t).toBe(42);
    await pool.teardown();
  });

  it('applies overrides over fixtures', async () => {
    const pool = createFixturePool(twoScopedFixtures(), new Map(), { test: 100 });
    expect(await pool.resolve<number>('test')).toBe(100);
    await pool.teardown();
  });

  it('throws for unknown fixtures', async () => {
    const pool = createFixturePool({}, new Map());
    await expect(pool.resolve('nope')).rejects.toThrow(/Unknown fixture/);
  });

  it('throws when a fixture never calls use', async () => {
    const pool = createFixturePool({ broken: async () => undefined }, new Map());
    await expect(pool.resolve('broken')).rejects.toThrow(/never called use/);
  });
});

describe('discovery', () => {
  it('finds test files matching the default patterns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'discover-'));
    writeFileSync(join(dir, 'a.test.ts'), '');
    writeFileSync(join(dir, 'b.spec.ts'), '');
    writeFileSync(join(dir, 'c.ts'), '');
    const found = discoverFiles(dir);
    const rels = found.map((f) => f.relativePath).sort();
    expect(rels).toEqual(['a.test.ts', 'b.spec.ts']);
  });

  it('applies ignore patterns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'discover-'));
    writeFileSync(join(dir, 'a.test.ts'), '');
    writeFileSync(join(dir, 'skip.test.ts'), '');
    const found = discoverFiles(dir, { testMatch: ['**/*.test.ts'], testIgnore: ['**/skip.test.ts'] });
    expect(found.map((f) => f.relativePath)).toEqual(['a.test.ts']);
  });

  it('matches nested paths with ** patterns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'discover-'));
    mkdirSync(join(dir, 'sub'), { recursive: true });
    writeFileSync(join(dir, 'sub', 'deep.test.ts'), '');
    const found = discoverFiles(dir, { testMatch: ['**/*.test.ts'], testIgnore: [] });
    expect(found.map((f) => f.relativePath)).toEqual(['sub/deep.test.ts']);
  });
});

describe('effectiveTimeout', () => {
  it('uses the configured timeout by default', () => {
    const case_: TestCase = {
      title: 't',
      file: 'f',
      suite: { title: '', file: 'f', parent: null, children: [], tests: [], hooks: {}, annotations: {}, use: {} },
      body: () => undefined,
      options: {},
      annotations: {},
    };
    expect(effectiveTimeout(1000, case_)).toBe(1000);
  });

  it('uses the per-test timeout override', () => {
    const case_: TestCase = {
      title: 't',
      file: 'f',
      suite: { title: '', file: 'f', parent: null, children: [], tests: [], hooks: {}, annotations: {}, use: {} },
      body: () => undefined,
      options: {},
      annotations: {},
      timeout: 2500,
    };
    expect(effectiveTimeout(1000, case_)).toBe(2500);
  });

  it('applies the slow factor', () => {
    const case_: TestCase = {
      title: 't',
      file: 'f',
      suite: { title: '', file: 'f', parent: null, children: [], tests: [], hooks: {}, annotations: {}, use: {} },
      body: () => undefined,
      options: {},
      annotations: {},
    };
    expect(effectiveTimeout(1000, case_, 3)).toBe(3000);
  });
});

describe('TestInfo attachments', () => {
  it('records inline and path attachments', async () => {
    const case_: TestCase = {
      title: 'att',
      file: 'f',
      suite: { title: '', file: 'f', parent: null, children: [], tests: [], hooks: {}, annotations: {}, use: {} },
      body: () => undefined,
      options: {},
      annotations: {},
    };
    const info: TestInfo = createTestInfo(case_, 'default', 1000, []);
    await info.attach('inline', { body: 'hello', contentType: 'text/plain' });
    await info.attach('file', { path: '/tmp/x.txt' });
    expect(info.attachments).toHaveLength(2);
    expect(info.attachments[0]!.body).toBe('hello');
    expect(info.attachments[1]!.path).toBe('/tmp/x.txt');
  });
});
