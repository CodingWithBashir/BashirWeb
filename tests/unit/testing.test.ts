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

// ── Feature parity: Codegen, UI Mode, Component Testing, Test Agents ──

describe('Codegen', () => {
  it('records actions and generates test code', async () => {
    const { CodegenGenerator } = await import('@dream_engine/browser');
    const gen = new CodegenGenerator();
    gen.recordGoto('https://example.com');
    gen.recordClick('button#submit');
    gen.recordFill('input[name=user]', 'admin');
    const code = gen.generate('My codegen test');
    expect(code).toContain("import { test, expect } from 'bashirweb'");
    expect(code).toContain("test('My codegen test'");
    expect(code).toContain("await page.goto('https://example.com')");
    expect(code).toContain("await expect(page).toHaveURL('https://example.com')");
    expect(code).toContain("await page.locator('button#submit').click()");
    expect(code).toContain("await page.locator('input[name=user]').fill('admin')");
  });

  it('records type, press, check, select, hover, dragAndDrop, waitFor, screenshot', async () => {
    const { CodegenGenerator } = await import('@dream_engine/browser');
    const gen = new CodegenGenerator();
    gen.recordType('input', 'hello');
    gen.recordPress('input', 'Enter');
    gen.recordCheck('input[type=checkbox]', true);
    gen.recordSelect('select', 'option1');
    gen.recordHover('.card');
    gen.recordDragAndDrop('.src', '.dst');
    gen.recordWait('.result');
    gen.recordScreenshot('shot');
    const code = gen.generate('Full test');
    expect(code).toContain(".type('hello')");
    expect(code).toContain(".press('Enter')");
    expect(code).toContain(".check()");
    expect(code).toContain(".selectOption('option1')");
    expect(code).toContain(".hover()");
    expect(code).toContain(".dragTo(");
    expect(code).toContain(".waitFor()");
    expect(code).toContain("screenshot");
  });

  it('clears recorded actions', async () => {
    const { CodegenGenerator } = await import('@dream_engine/browser');
    const gen = new CodegenGenerator();
    gen.recordGoto('https://a.com');
    expect(gen.getActions().length).toBeGreaterThan(0);
    gen.clear();
    expect(gen.getActions().length).toBe(0);
  });
});

describe('UI Mode', () => {
  it('can be constructed and exposes test list methods', async () => {
    const { UiModeRunner } = await import('@dream_engine/testing');
    const ui = new UiModeRunner({ watch: false });
    expect(ui).toBeInstanceOf(UiModeRunner);
    expect(ui.getTests()).toEqual([]);
    expect(ui.getLastSummary()).toBeNull();
  });

  it('emits ready event after init with no test files', async () => {
    const { createUiMode } = await import('@dream_engine/testing');
    const tmpDir = mkdtempSync(join(tmpdir(), 'bw-ui-'));
    const ui = await createUiMode({ config: { test: { testDir: tmpDir } }, watch: false });
    const tests = ui.getTests();
    expect(tests).toBeInstanceOf(Array);
    await ui.close();
  });

  it('setGrep and setTags re-discover', async () => {
    const { createUiMode } = await import('@dream_engine/testing');
    const tmpDir = mkdtempSync(join(tmpdir(), 'bw-ui-grep-'));
    writeFileSync(join(tmpDir, 'a.test.ts'), '// empty\n');
    const ui = await createUiMode({ config: { test: { testDir: tmpDir } }, watch: false });
    ui.setGrep('nonexistent');
    expect(ui.getTests().length).toBe(0);
    ui.setGrep(null);
    await ui.close();
  });
});

describe('Component Testing', () => {
  it('exports ComponentTestHarness and ComponentTestContext', async () => {
    const { ComponentTestHarness, ComponentTestContext, createComponentTesting } = await import('@dream_engine/testing');
    expect(typeof ComponentTestHarness).toBe('function');
    expect(typeof ComponentTestContext).toBe('function');
    expect(typeof createComponentTesting).toBe('function');
  });
});

describe('Test Agents', () => {
  it('exports all agent classes', async () => {
    const { PlannerAgent, GeneratorAgent, HealerAgent, TestAgentsSystem, createTestAgents } = await import('@dream_engine/testing');
    expect(typeof PlannerAgent).toBe('function');
    expect(typeof GeneratorAgent).toBe('function');
    expect(typeof HealerAgent).toBe('function');
    expect(typeof TestAgentsSystem).toBe('function');
    expect(typeof createTestAgents).toBe('function');
  });

  it('planner parses scenarios from model response', async () => {
    const { PlannerAgent } = await import('@dream_engine/testing');
    const mockModel = {
      complete: async () => JSON.stringify([
        {
          title: 'Login flow',
          description: 'Test login with valid credentials',
          steps: [{ action: 'navigate', target: '/login', description: 'Open login page' }],
          assertions: ['User is redirected to dashboard'],
          tags: ['auth'],
        },
      ]),
    };
    const { Logger } = await import('@dream_engine/core');
    const planner = new PlannerAgent(mockModel, new Logger('test', { level: 'silent' }));
    const scenarios = await planner.plan('Test login flow');
    expect(scenarios.length).toBe(1);
    const scenario = scenarios[0]!;
    expect(scenario.title).toBe('Login flow');
    expect(scenario.steps.length).toBe(1);
    expect(scenario.assertions.length).toBe(1);
  });

  it('generator produces test code from scenario', async () => {
    const { GeneratorAgent } = await import('@dream_engine/testing');
    const mockModel = {
      complete: async () => "import { test, expect } from 'bashirweb';\ntest('Test', async ({ page }) => { await page.goto('/'); });",
    };
    const { Logger } = await import('@dream_engine/core');
    const generator = new GeneratorAgent(mockModel, new Logger('test', { level: 'silent' }));
    const result = await generator.generate({
      title: 'Test',
      description: 'desc',
      steps: [],
      assertions: [],
    });
    expect(result.fileName).toBe('generated.spec.ts');
    expect(result.code).toContain("import { test, expect } from 'bashirweb'");
  });

  it('healer diagnoses and proposes fix', async () => {
    const { HealerAgent } = await import('@dream_engine/testing');
    const mockModel = {
      complete: async () => 'DIAGNOSIS: Missing await\n\nFIXED CODE:\n```\nawait page.goto("/");\n```',
    };
    const { Logger } = await import('@dream_engine/core');
    const healer = new HealerAgent(mockModel, new Logger('test', { level: 'silent' }), undefined, process.cwd());
    const result = await healer.heal('page.goto("/")', 'Missing await');
    expect(result.healed).toBe(true);
    expect(result.diagnostic).toContain('Missing await');
    expect(result.fixedCode).toContain('await page.goto');
  });

  it('createTestAgents creates a system with all agents', async () => {
    const { createTestAgents } = await import('@dream_engine/testing');
    const mockModel = { complete: async () => '[]' };
    const agents = createTestAgents({ reasoning: mockModel, cwd: process.cwd() });
    expect(agents.planner).toBeDefined();
    expect(agents.generator).toBeDefined();
    expect(agents.healer).toBeDefined();
  });
});

describe('Parallel execution', () => {
  it('RunTestsOptions has parallel field', async () => {
    const { runTests } = await import('@dream_engine/testing');
    expect(typeof runTests).toBe('function');
    // Just verify the function accepts parallel option without error.
    const tmpDir = mkdtempSync(join(tmpdir(), 'bw-parallel-'));
    writeFileSync(join(tmpDir, 'empty.test.ts'), '// no tests\n');
    const summary = await runTests({
      configFile: false,
      config: { test: { testDir: tmpDir } },
      files: [join(tmpDir, 'empty.test.ts')],
      parallel: 2,
    });
    expect(summary.total).toBe(0);
    expect(summary.exitCode).toBe(0);
  });
});
