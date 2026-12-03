/**
 * Fixture engine: resolves a fixture map with test/worker scopes, dependency
 * injection, teardown and overrides (from `test.use()` and project `use`).
 *
 * A fixture function receives its dependencies and a `use(value)` callback. Code
 * after `await use(value)` runs as teardown when the scope ends.
 */
import type { FixtureDef, FixtureFn, FixtureMap, FixtureScope } from './types.js';

export interface FixturePool {
  /** Resolves the fixture named `name` (throws if unknown). */
  resolve<T = unknown>(name: string): Promise<T>;
  /** Releases all test-scoped fixtures (called after each test). */
  teardown(): Promise<void>;
  /** Releases all worker-scoped fixtures (called when the worker exits). */
  dispose(): Promise<void>;
  /** Values currently held (mainly for diagnostics). */
  values(): Record<string, unknown>;
}

export interface ActiveFixture {
  name: string;
  scope: FixtureScope;
  fn: FixtureFn<unknown>;
  value: unknown;
  /** True once the fixture body finished providing the value (teardown can run). */
  provided: boolean;
  /** Teardown promise, started when the scope ends. */
  teardownPromise?: Promise<void>;
  /** The fixture body promise (pending until teardown resolves the `use()` promise). */
  bodyPromise?: Promise<void>;
  /** Resolves the `use()` promise, unblocking the fixture body's teardown code. */
  resolveTeardown?: () => void;
}

function normalize(def: FixtureDef): { scope: FixtureScope; fn: FixtureFn<unknown> } {
  if (Array.isArray(def)) return { scope: def[0], fn: def[1] as FixtureFn<unknown> };
  return { scope: 'test', fn: def as FixtureFn<unknown> };
}

/**
 * Creates a fixture pool for one test. Worker-scoped fixtures are cached in
 * `workerShared` so they are created once per worker and torn down by `dispose()`.
 */
export function createFixturePool(
  fixtures: FixtureMap,
  workerShared: Map<string, ActiveFixture>,
  overrides: Record<string, unknown> = {},
): FixturePool {
  const testScoped = new Map<string, ActiveFixture>();

  async function runFixture(name: string, fn: FixtureFn<unknown>): Promise<ActiveFixture> {
    let providedValue: unknown;
    let provided = false;
    // `use()` returns a promise that resolves only when the scope ends, so the
    // code after `await use(value)` in the fixture body runs as teardown.
    let resolveTeardown: (() => void) | undefined;
    let resolveProvided: (() => void) | undefined;
    const usePromise = new Promise<void>((res) => {
      resolveTeardown = res;
    });
    const providedPromise = new Promise<void>((res) => {
      resolveProvided = res;
    });
    const use = (value: unknown): Promise<void> => {
      provided = true;
      providedValue = value;
      resolveProvided?.();
      return usePromise;
    };
    // Lazy dependency proxy: each dependency is resolved on first access, so a
    // fixture only pays for the fixtures it actually uses.
    const depsCache: Record<string, unknown> = {};
    const deps = new Proxy(depsCache, {
      get(_target, prop: string | symbol) {
        if (typeof prop !== 'string') return undefined;
        if (Object.prototype.hasOwnProperty.call(depsCache, prop)) return depsCache[prop];
        if (prop === name || Object.prototype.hasOwnProperty.call(overrides, prop)) {
          return overrides[prop];
        }
        const def = fixtures[prop];
        if (def === undefined) return undefined;
        const p = resolve(prop) as Promise<unknown>;
        depsCache[prop] = p;
        return p;
      },
    });
    let bodyError: unknown;
    const bodyPromise = (async () => {
      try {
        await fn(deps, use);
      } catch (error) {
        bodyError = error;
      }
    })();
    // Wait until the fixture has called use() (or thrown before it). The body
    // stays suspended at `await use(value)` until teardown resolves the promise.
    await Promise.race([providedPromise, bodyPromise]);
    if (!provided) {
      if (bodyError) throw bodyError;
      throw new Error(`Fixture "${name}" never called use()`);
    }
    return {
      name,
      scope: normalize(fixtures[name] as FixtureDef).scope,
      fn,
      value: providedValue,
      provided: true,
      bodyPromise,
      resolveTeardown: resolveTeardown!,
    };
  }


  async function resolve<T>(name: string): Promise<T> {
    if (Object.prototype.hasOwnProperty.call(overrides, name)) {
      return overrides[name] as T;
    }
    const def = fixtures[name];
    if (def === undefined) {
      throw new Error(`Unknown fixture "${name}". Declare it with test.extend({ ${name}: ... }) or override it with test.use().`);
    }
    if (typeof def !== 'function' && !Array.isArray(def)) {
      throw new Error(`Fixture "${name}" has an invalid definition. Use test.extend({ ${name}: (deps, use) => ... }) or override it with test.use().`);
    }
    const { scope, fn } = normalize(def as FixtureDef);
    if (scope === 'worker') {
      const existing = workerShared.get(name);
      if (existing) return existing.value as T;
      const active = await runFixture(name, fn);
      workerShared.set(name, active);
      return active.value as T;
    }
    const existing = testScoped.get(name);
    if (existing) return existing.value as T;
    const active = await runFixture(name, fn);
    testScoped.set(name, active);
    return active.value as T;
  }

  async function runTeardown(fixture: ActiveFixture): Promise<void> {
    if (fixture.teardownPromise) return fixture.teardownPromise;
    fixture.teardownPromise = (async () => {
      // Resolve the use() promise: the fixture body's code after `await use(value)`
      // now runs as teardown.
      fixture.resolveTeardown?.();
      await fixture.bodyPromise;
    })();
    return fixture.teardownPromise;
  }

  async function teardown(): Promise<void> {
    const entries = [...testScoped.values()].reverse();
    testScoped.clear();
    await Promise.all(entries.map((f) => runTeardown(f)));
  }

  async function dispose(): Promise<void> {
    await teardown();
    const entries = [...workerShared.values()];
    workerShared.clear();
    await Promise.all(entries.map((f) => runTeardown(f)));
  }

  function values(): Record<string, unknown> {
    return {
      ...Object.fromEntries([...workerShared.values()].map((f) => [f.name, f.value])),
      ...Object.fromEntries([...testScoped.values()].map((f) => [f.name, f.value])),
    };
  }

  return { resolve, teardown, dispose, values };
}
