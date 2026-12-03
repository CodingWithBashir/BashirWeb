/**
 * Test registration: `test()`, `test.describe()`, hooks, modifiers, `test.use()`,
 * `test.extend()`, `test.step()` and `test.info()`.
 *
 * Test files call `test(...)` at module top level. The runner (or worker) points the
 * registry at the file being loaded, imports it, then collects the registered suites.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createId } from '@bashirweb/core';
import type {
  FixtureMap,
  HookBody,
  Suite,
  SuiteHooks,
  TestCase,
  TestBody,
  TestInfo,
  TestOptions,
} from './types.js';

/** Everything the registration API needs to know about the file being loaded. */
export interface RegistrationContext {
  file: string;
  suites: Suite[];
  fixtureOverrides: Record<string, unknown>;
  timeout?: number;
  annotations: { skip?: boolean; only?: boolean; fixme?: boolean };
}

/** The object returned by `test.extend()`: a test API bound to a fixture set. */
export interface TestApi<F extends FixtureMap = FixtureMap> {
  (title: string, body: TestBody<F>): void;
  (title: string, options: TestOptions, body: TestBody<F>): void;
  describe(title: string, body: (api: TestApi<F>) => void): void;
  describe(title: string, options: TestOptions, body: (api: TestApi<F>) => void): void;
  beforeAll(body: HookBody<F>): void;
  afterAll(body: HookBody<F>): void;
  beforeEach(body: HookBody<F>): void;
  afterEach(body: HookBody<F>): void;
  skip(title: string, body: TestBody<F>): void;
  skip(title: string, options: TestOptions, body: TestBody<F>): void;
  skip(): void;
  only(title: string, body: TestBody<F>): void;
  only(title: string, options: TestOptions, body: TestBody<F>): void;
  fixme(title: string, body: TestBody<F>): void;
  fixme(title: string, options: TestOptions, body: TestBody<F>): void;
  fail(title: string, body: TestBody<F>): void;
  fail(title: string, options: TestOptions, body: TestBody<F>): void;
  slow(): void;
  setTimeout(ms: number): void;
  use(options: Record<string, unknown>): void;
  extend(fixtures: FixtureMap): TestApi<F & typeof fixtures>;
  step<T>(title: string, body: () => Promise<T> | T): Promise<T>;
  info(): TestInfo;
  readonly fixtures: F;
}

interface RegistrationState {
  ctx: RegistrationContext | null;
  suiteStack: Suite<FixtureMap>[];
  slowFactor: number;
  timeoutOverride?: number;
}

const state: RegistrationState = {
  ctx: null,
  suiteStack: [],
  slowFactor: 1,
  timeoutOverride: undefined,
};

/** Points the registry at a file about to be imported. */
export function beginFile(file: string, fixtureOverrides: Record<string, unknown> = {}): RegistrationContext {
  const ctx: RegistrationContext = { file, suites: [], fixtureOverrides, annotations: {} };
  state.ctx = ctx;
  state.suiteStack = [];
  state.slowFactor = 1;
  state.timeoutOverride = undefined;
  return ctx;
}

/** Collects and clears the suites registered for a file. */
export function collectFile(): Suite[] {
  const ctx = state.ctx;
  state.ctx = null;
  state.suiteStack = [];
  return ctx ? ctx.suites : [];
}

/** The suite currently being defined (the innermost describe, or the file root). */
function currentSuite(): Suite<FixtureMap> {
  const ctx = state.ctx;
  if (!ctx) throw new Error('test(): registration is only valid while a test file is being loaded');
  const top = state.suiteStack[state.suiteStack.length - 1];
  if (top) return top;
  const root: Suite<FixtureMap> = {
    title: '',
    file: ctx.file,
    parent: null,
    children: [],
    tests: [],
    hooks: {},
    annotations: {},
    use: { ...ctx.fixtureOverrides },
  };
  ctx.suites.push(root);
  state.suiteStack.push(root);
  return root;
}

function fullTitle(suite: Suite<FixtureMap>, title: string): string {
  const parts: string[] = [];
  let s: Suite<FixtureMap> | null = suite;
  while (s && s.title) {
    parts.unshift(s.title);
    s = s.parent;
  }
  parts.push(title);
  return parts.join(' › ');
}

function addTest<F extends FixtureMap>(
  title: string,
  options: TestOptions | undefined,
  body: TestBody<F>,
  annotations: TestInfo['annotations'],
): void {
  const suite = currentSuite();
  const opts = options ?? {};
  const tags = opts.tag === undefined ? [] : Array.isArray(opts.tag) ? opts.tag : [opts.tag];
  const entry: TestCase = {
    title: fullTitle(suite, title),
    file: suite.file,
    suite,
    body: body as unknown as TestBody,
    options: { ...opts, tag: tags },
    annotations: { ...annotations },
    timeout: opts.timeout ?? state.timeoutOverride,
  };
  suite.tests.push(entry);
}

/**
 * Creates the test API bound to a fixture set. The base API (no fixtures) is created once
 * and `extend()` produces derived APIs with merged fixtures, matching Playwright's model.
 */
function createTestApi<F extends FixtureMap>(fixtures: F): TestApi<F> {
  const api = ((title: string, optionsOrBody: TestOptions | TestBody<F>, maybeBody?: TestBody<F>) => {
    const options: TestOptions | undefined = typeof optionsOrBody === 'function' ? undefined : optionsOrBody;
    const body: TestBody<F> = typeof optionsOrBody === 'function' ? optionsOrBody : maybeBody!;
    if (typeof optionsOrBody === 'function' && maybeBody === undefined) addTest<F>(title, undefined, body, {});
    else if (maybeBody === undefined) throw new Error(`test("${title}") requires a body function`);
    else addTest<F>(title, options, body, {});
  }) as TestApi<F>;

  api.describe = (title: string, optionsOrBody: TestOptions | ((api: TestApi<F>) => void), maybeBody?: (api: TestApi<F>) => void) => {
    const options: TestOptions | undefined = typeof optionsOrBody === 'function' ? undefined : optionsOrBody;
    const body: (api: TestApi<F>) => void = typeof optionsOrBody === 'function' ? optionsOrBody : maybeBody!;
    if (maybeBody === undefined && typeof optionsOrBody !== 'function') throw new Error(`describe("${title}") requires a body function`);
    const parent = currentSuite();
    const suite: Suite<F> = {
      title,
      file: parent.file,
      parent: parent as unknown as Suite<F>,
      children: [],
      tests: [],
      hooks: {},
      annotations: { ...parent.annotations },
      use: { ...parent.use, ...(options?.use ?? {}) },
      timeout: options?.timeout,
    };
    parent.children.push(suite as unknown as Suite<FixtureMap>);
    state.suiteStack.push(suite as unknown as Suite<FixtureMap>);
    try {
      body(api);
    } finally {
      state.suiteStack.pop();
    }
  };

  api.beforeAll = (body: HookBody<F>) => {
    currentSuite().hooks.beforeAll ??= [];
    (currentSuite().hooks.beforeAll as HookBody<FixtureMap>[]).push(body as unknown as HookBody<FixtureMap>);
  };
  api.afterAll = (body: HookBody<F>) => {
    currentSuite().hooks.afterAll ??= [];
    (currentSuite().hooks.afterAll as HookBody<FixtureMap>[]).push(body as unknown as HookBody<FixtureMap>);
  };
  api.beforeEach = (body: HookBody<F>) => {
    currentSuite().hooks.beforeEach ??= [];
    (currentSuite().hooks.beforeEach as HookBody<FixtureMap>[]).push(body as unknown as HookBody<FixtureMap>);
  };
  api.afterEach = (body: HookBody<F>) => {
    currentSuite().hooks.afterEach ??= [];
    (currentSuite().hooks.afterEach as HookBody<FixtureMap>[]).push(body as unknown as HookBody<FixtureMap>);
  };

  api.skip = ((...args: unknown[]) => {
    if (args.length === 0) {
      // Runtime skip: applied to the test currently running (see TestInfo.skip).
      currentRuntimeInfo()?.skip('test.skip() called at runtime');
      return;
    }
    const [title, optionsOrBody, maybeBody] = args as [string, TestOptions | TestBody<F>, TestBody<F>?];
    const options: TestOptions | undefined = typeof optionsOrBody === 'function' ? undefined : optionsOrBody;
    const body: TestBody<F> = typeof optionsOrBody === 'function' ? optionsOrBody : maybeBody!;
    addTest<F>(title, options, body, { skip: true });
  }) as TestApi<F>['skip'];

  api.only = ((...args: unknown[]) => {
    const [title, optionsOrBody, maybeBody] = args as [string, TestOptions | TestBody<F>, TestBody<F>?];
    const options: TestOptions | undefined = typeof optionsOrBody === 'function' ? undefined : optionsOrBody;
    const body: TestBody<F> = typeof optionsOrBody === 'function' ? optionsOrBody : maybeBody!;
    addTest<F>(title, options, body, { only: true });
  }) as TestApi<F>['only'];

  api.fixme = ((...args: unknown[]) => {
    const [title, optionsOrBody, maybeBody] = args as [string, TestOptions | TestBody<F>, TestBody<F>?];
    const options: TestOptions | undefined = typeof optionsOrBody === 'function' ? undefined : optionsOrBody;
    const body: TestBody<F> = typeof optionsOrBody === 'function' ? optionsOrBody : maybeBody!;
    addTest<F>(title, options, body, { fixme: true });
  }) as TestApi<F>['fixme'];

  api.fail = ((...args: unknown[]) => {
    const [title, optionsOrBody, maybeBody] = args as [string, TestOptions | TestBody<F>, TestBody<F>?];
    const options: TestOptions | undefined = typeof optionsOrBody === 'function' ? undefined : optionsOrBody;
    const body: TestBody<F> = typeof optionsOrBody === 'function' ? optionsOrBody : maybeBody!;
    addTest<F>(title, options, body, { fail: true });
  }) as TestApi<F>['fail'];

  api.slow = () => {
    state.slowFactor = 3;
  };
  api.setTimeout = (ms: number) => {
    state.timeoutOverride = ms;
  };
  api.use = (options: Record<string, unknown>) => {
    currentSuite().use = { ...currentSuite().use, ...options };
  };
  api.extend = (extra: FixtureMap) => createTestApi({ ...(fixtures as FixtureMap), ...extra } as F & typeof extra);
  api.step = async <T>(title: string, body: () => Promise<T> | T): Promise<T> => {
    const info = currentRuntimeInfo();
    if (!info) return body();
    const started = Date.now();
    try {
      const result = await body();
      info.steps.push({ title, duration: Date.now() - started });
      return result;
    } catch (error) {
      info.steps.push({ title, duration: Date.now() - started, error: (error as Error).message });
      throw error;
    }
  };
  api.info = () => {
    const info = currentRuntimeInfo();
    if (!info) throw new Error('test.info() can only be called inside a running test or hook');
    return info;
  };
  Object.defineProperty(api, 'fixtures', { value: fixtures, enumerable: true });
  return api;
}

/** The base test API exported to test files. */
export const test: TestApi = createTestApi({});

/** Exported for the runner: builds a derived API with extra fixtures. */
export function extendTest(fixtures: FixtureMap): TestApi {
  return createTestApi(fixtures);
}

/** The TestInfo of the test currently running in this async context (undefined outside). */
export function currentRuntimeInfo(): TestInfo | undefined {
  return infoStorage.getStore();
}

const infoStorage = new AsyncLocalStorage<TestInfo>();

/** Runs `fn` with `info` as the current TestInfo (used by the runner). */
export function runWithInfo<T>(info: TestInfo, fn: () => Promise<T> | T): Promise<T> {
  return Promise.resolve(infoStorage.run(info, fn));
}

/** Creates a TestInfo for a test case about to run. */
export function createTestInfo(case_: TestCase, project: string, timeout: number, tags: string[]): TestInfo {
  const info: TestInfo = {
    id: createId('test'),
    title: case_.title,
    file: case_.file,
    project,
    tags,
    timeout,
    status: 'passed',
    duration: 0,
    retries: 0,
    steps: [],
    attachments: [],
    annotations: { ...case_.annotations },
    attach: async (name, options) => {
      const contentType = options.contentType ?? (options.path ? 'application/octet-stream' : 'text/plain');
      info.attachments.push({ name, contentType, path: options.path, body: options.body });
    },
    skip: (reason) => {
      info.annotations.skip = true;
      info.status = 'skipped';
      if (reason) info.error = { message: reason };
    },
    setTimeout: (ms) => {
      info.timeout = ms;
    },
  };
  return info;
}

/** Computes the effective timeout for a test (configured timeout × slow factor). */
export function effectiveTimeout(configured: number, case_: TestCase, slowFactor = 1): number {
  const base = case_.timeout ?? configured;
  return Math.round(base * slowFactor);
}

export type { SuiteHooks };
