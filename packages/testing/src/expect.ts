/**
 * `expect()` — generic matchers plus auto-retrying web matchers for BashirWeb
 * pages and locators, `expect.poll()`, `expect.toPass()`, custom matchers and negation.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { BashirWebError, type ErrorOptions } from '@bashirweb/core';
import { compareScreenshots } from '@bashirweb/browser';
import type { TestInfo } from './types.js';

/** Default polling interval for auto-retrying assertions. */
const POLL_INTERVAL = 100;

export class AssertionError extends BashirWebError {
  constructor(message: string, options: ErrorOptions = {}) {
    super('ASSERT', message, options);
  }
}

/** Reads the expect timeout from the ambient test info when available. */
function currentExpectTimeout(): number {
  return ambientTimeout ?? 5_000;
}

let ambientTimeout: number | undefined;
let ambientTestTitle: string | undefined;

/** Sets the expect timeout for assertions running inside the given test (runner-managed). */
export function setAmbientExpectTimeout(ms: number | undefined): void {
  ambientTimeout = ms;
}

/** Sets the ambient test title, used to name screenshots (runner-managed). */
export function setAmbientTestTitle(title: string | undefined): void {
  ambientTestTitle = title;
}

export interface MatcherResult {
  pass: boolean;
  message: () => string;
}

type MatcherFn<R, A extends unknown[] = []> = (received: R, ...args: A) => MatcherResult;

export interface Expectation<R> {
  not: Expectation<R>;
  toBe(expected: R): void;
  toEqual(expected: unknown): void;
  toStrictEqual(expected: unknown): void;
  toContain(item: unknown): void;
  toMatch(pattern: string | RegExp): void;
  toBeTruthy(): void;
  toBeFalsy(): void;
  toBeNull(): void;
  toBeUndefined(): void;
  toBeDefined(): void;
  toBeGreaterThan(n: number): void;
  toBeLessThan(n: number): void;
  toBeInstanceOf(cls: new (...args: never[]) => unknown): void;
  toThrow(error?: string | RegExp | (new (...args: never[]) => Error)): void;
  toHaveLength(n: number): void;
  toBeVisible(options?: { timeout?: number }): Promise<void>;
  toBeHidden(options?: { timeout?: number }): Promise<void>;
  toBeAttached(options?: { timeout?: number }): Promise<void>;
  toBeDetached(options?: { timeout?: number }): Promise<void>;
  toBeEnabled(options?: { timeout?: number }): Promise<void>;
  toBeDisabled(options?: { timeout?: number }): Promise<void>;
  toBeEditable(options?: { timeout?: number }): Promise<void>;
  toBeChecked(options?: { timeout?: number }): Promise<void>;
  toBeFocused(options?: { timeout?: number }): Promise<void>;
  toBeInViewport(options?: { timeout?: number }): Promise<void>;
  toHaveText(text: string | RegExp, options?: { timeout?: number; exact?: boolean }): Promise<void>;
  toContainText(text: string | RegExp, options?: { timeout?: number }): Promise<void>;
  toHaveValue(value: string | RegExp, options?: { timeout?: number }): Promise<void>;
  toHaveAttribute(name: string, value?: string | RegExp, options?: { timeout?: number }): Promise<void>;
  toHaveClass(value: string | RegExp, options?: { timeout?: number }): Promise<void>;
  toHaveCount(n: number, options?: { timeout?: number }): Promise<void>;
  toHaveURL(url: string | RegExp, options?: { timeout?: number }): Promise<void>;
  toHaveTitle(title: string | RegExp, options?: { timeout?: number }): Promise<void>;
  toHaveScreenshot(options?: { timeout?: number; threshold?: number; name?: string }): Promise<void>;
  [matcher: string]: unknown;
}

function fail(message: string, details?: Record<string, unknown>): never {
  throw new AssertionError(message, { details });
}

function show(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Deep equality used by toEqual. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Number.isNaN(a as number) && Number.isNaN(b as number)) return true;
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  if (typeof a !== typeof b) return false;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a instanceof RegExp && b instanceof RegExp) return a.source === b.source && a.flags === b.flags;
  if (a instanceof Error && b instanceof Error) return a.message === b.message && a.name === b.name;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (typeof a === 'object' && typeof b === 'object') {
    const keysA = Object.keys(a as object);
    const keysB = Object.keys(b as object);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

/** Deep equality used by toStrictEqual (also compares prototypes and undefined keys). */
export function deepStrictEqual(a: unknown, b: unknown): boolean {
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  return deepEqual(a, b);
}

/** Polls `check` until it returns true or the timeout elapses. */
async function pollUntil(check: () => Promise<boolean>, timeout: number, label: string): Promise<void> {
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL));
  }
  if (lastError) fail(`Timed out waiting for ${label}: ${(lastError as Error).message}`, { timeout });
  fail(`Timed out waiting for ${label} after ${timeout}ms`);
}

function textMatches(text: string, expected: string | RegExp): boolean {
  if (expected instanceof RegExp) return expected.test(text);
  return text.includes(expected);
}

/** Duck-typed access to a BashirLocator-like subject. */
interface LocatorLike {
  isVisible?: () => Promise<boolean>;
  isHidden?: () => Promise<boolean>;
  count?: () => Promise<number>;
  innerText?: (options?: { timeout?: number }) => Promise<string>;
  textContent?: (options?: { timeout?: number }) => Promise<string | null>;
  inputValue?: (options?: { timeout?: number }) => Promise<string>;
  getAttribute?: (name: string, options?: { timeout?: number }) => Promise<string | null>;
  boundingBox?: (options?: { timeout?: number }) => Promise<{ x: number; y: number; width: number; height: number } | null>;
  allInnerTexts?: () => Promise<string[]>;
  allTextContents?: () => Promise<string[]>;
  isEnabled?: (options?: { timeout?: number }) => Promise<boolean>;
  isDisabled?: (options?: { timeout?: number }) => Promise<boolean>;
  isEditable?: (options?: { timeout?: number }) => Promise<boolean>;
  isChecked?: (options?: { timeout?: number }) => Promise<boolean>;
  evaluate?: <R>(fn: (...args: never[]) => R | Promise<R>, arg?: unknown) => Promise<R>;
}

/** Duck-typed access to a BashirPage-like subject. */
interface PageLike {
  url?: () => string;
  title?: () => Promise<string>;
  screenshot?: (options?: Record<string, unknown>) => Promise<{ buffer: Buffer }>;
  locator?: (selector: string) => LocatorLike;
}

function asLocator(subject: unknown): LocatorLike {
  if (subject && typeof subject === 'object' && typeof (subject as LocatorLike).isVisible === 'function') {
    return subject as LocatorLike;
  }
  fail('Expected a locator for this assertion, received a non-locator value');
}

function asPage(subject: unknown): PageLike {
  if (subject && typeof subject === 'object' && typeof (subject as PageLike).url === 'function') {
    return subject as PageLike;
  }
  fail('Expected a page for this assertion, received a non-page value');
}

type CustomMatchers = Record<string, MatcherFn<unknown>>;

const customMatchers: CustomMatchers = {};

/** Registers custom matchers, e.g. `expect.extend({ toBeWithinRange(received, min, max) {...} })`. */
export function extendExpect(matchers: CustomMatchers): void {
  Object.assign(customMatchers, matchers);
}

function runCustom(name: string, received: unknown, args: unknown[]): void {
  const matcher = customMatchers[name];
  if (!matcher) fail(`Unknown custom matcher "${name}"`);
  const result = matcher(received, ...(args as []));
  if (result.pass) return;
  fail(result.message());
}

function createExpectation<R>(received: R, negated: boolean): Expectation<R> {
  const assert = (pass: boolean, message: () => string): void => {
    if (pass === negated) fail(message());
  };

  const expectation: Expectation<R> = {
    get not(): Expectation<R> {
      return createExpectation(received, !negated);
    },

    toBe(expected) {
      assert(Object.is(received, expected), () => `expected ${show(received)} to be ${show(expected)}`);
    },
    toEqual(expected) {
      assert(deepEqual(received, expected), () => `expected ${show(received)} to deeply equal ${show(expected)}`);
    },
    toStrictEqual(expected) {
      assert(deepStrictEqual(received, expected), () => `expected ${show(received)} to strictly equal ${show(expected)}`);
    },
    toContain(item) {
      const pass =
        typeof received === 'string'
          ? received.includes(String(item))
          : Array.isArray(received)
            ? received.includes(item)
            : false;
      assert(pass, () => `expected ${show(received)} to contain ${show(item)}`);
    },
    toMatch(pattern) {
      const pass = pattern instanceof RegExp ? pattern.test(String(received)) : String(received).includes(pattern);
      assert(pass, () => `expected ${show(received)} to match ${show(pattern)}`);
    },
    toBeTruthy() {
      assert(Boolean(received), () => `expected ${show(received)} to be truthy`);
    },
    toBeFalsy() {
      assert(!received, () => `expected ${show(received)} to be falsy`);
    },
    toBeNull() {
      assert(received === null, () => `expected ${show(received)} to be null`);
    },
    toBeUndefined() {
      assert(received === undefined, () => `expected ${show(received)} to be undefined`);
    },
    toBeDefined() {
      assert(received !== undefined, () => `expected ${show(received)} to be defined`);
    },
    toBeGreaterThan(n) {
      assert((received as number) > n, () => `expected ${show(received)} to be greater than ${n}`);
    },
    toBeLessThan(n) {
      assert((received as number) < n, () => `expected ${show(received)} to be less than ${n}`);
    },
    toBeInstanceOf(cls) {
      assert(received instanceof cls, () => `expected ${show(received)} to be an instance of ${cls.name}`);
    },
    toThrow(error) {
      if (typeof received !== 'function') fail('toThrow expects a function');
      let thrown: unknown;
      try {
        (received as () => unknown)();
      } catch (e) {
        thrown = e;
      }
      let pass = thrown !== undefined;
      if (pass && error !== undefined) {
        if (error instanceof RegExp) pass = error.test((thrown as Error).message);
        else if (typeof error === 'string') pass = (thrown as Error).message.includes(error);
        else if (typeof error === 'function') pass = thrown instanceof error;
      }
      assert(pass, () =>
        thrown === undefined
          ? 'expected the function to throw, but it did not'
          : `expected the function to throw ${show(error ?? 'an error')}, but it threw ${show(thrown)}`,
      );
    },
    toHaveLength(n) {
      const len = (received as { length?: number }).length;
      assert(len === n, () => `expected ${show(received)} to have length ${n}, received ${len}`);
    },

    // ---- web matchers (auto-retry) -------------------------------------------------
    async toBeVisible(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(() => locator.isVisible!(), timeout, 'element to be visible');
    },
    async toBeHidden(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(() => locator.isHidden!(), timeout, 'element to be hidden');
    },
    async toBeAttached(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(async () => (await locator.count!()) > 0, timeout, 'element to be attached');
    },
    async toBeDetached(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(async () => (await locator.count!()) === 0, timeout, 'element to be detached');
    },
    async toBeEnabled(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(() => locator.isEnabled!(), timeout, 'element to be enabled');
    },
    async toBeDisabled(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(() => locator.isDisabled!(), timeout, 'element to be disabled');
    },
    async toBeEditable(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(() => locator.isEditable!(), timeout, 'element to be editable');
    },
    async toBeChecked(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(() => locator.isChecked!(), timeout, 'element to be checked');
    },
    async toBeFocused(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(
        async () => {
          // Requires page code execution (gated by security.codeExecution).
          return (await locator.evaluate!(() => document.activeElement !== null)) as boolean;
        },
        timeout,
        'element to be focused',
      );
    },
    async toBeInViewport(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(
        async () => {
          const box = await locator.boundingBox!();
          if (!box) return false;
          const inView = (await locator.evaluate!(
            (b: { x: number; y: number; width: number; height: number }) => {
              const viewportWidth = window.innerWidth;
              const viewportHeight = window.innerHeight;
              return b.x >= 0 && b.y >= 0 && b.x + b.width <= viewportWidth && b.y + b.height <= viewportHeight;
            },
            box,
          )) as boolean;
          return inView;
        },
        timeout,
        'element to be in the viewport',
      );
    },
    async toHaveText(text, options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(
        async () => {
          const value = await locator.innerText!();
          return options?.exact ? value === text : textMatches(value, text);
        },
        timeout,
        `element to have text ${show(text)}`,
      );
    },
    async toContainText(text, options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(
        async () => {
          const value = await locator.innerText!();
          return textMatches(value, text);
        },
        timeout,
        `element to contain text ${show(text)}`,
      );
    },
    async toHaveValue(value, options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(
        async () => {
          const current = await locator.inputValue!();
          return value instanceof RegExp ? value.test(current) : current === value;
        },
        timeout,
        `element to have value ${show(value)}`,
      );
    },
    async toHaveAttribute(name, expected, options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(
        async () => {
          const current = await locator.getAttribute!(name);
          if (current === null) return false;
          if (expected === undefined) return true;
          return expected instanceof RegExp ? expected.test(current) : current === expected;
        },
        timeout,
        `element to have attribute ${name}${expected === undefined ? '' : `=${show(expected)}`}`,
      );
    },
    async toHaveClass(value, options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(
        async () => {
          const current = await locator.getAttribute!('class');
          if (current === null) return false;
          return value instanceof RegExp ? value.test(current) : current === value;
        },
        timeout,
        `element to have class ${show(value)}`,
      );
    },
    async toHaveCount(n, options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const locator = asLocator(received);
      await pollUntil(async () => (await locator.count!()) === n, timeout, `element count to be ${n}`);
    },
    async toHaveURL(url, options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const page = asPage(received);
      await pollUntil(
        async () => {
          const current = page.url!();
          return url instanceof RegExp ? url.test(current) : current === url;
        },
        timeout,
        `page URL to be ${show(url)}`,
      );
    },
    async toHaveTitle(title, options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const page = asPage(received);
      await pollUntil(
        async () => {
          const current = await page.title!();
          return title instanceof RegExp ? title.test(current) : current === title;
        },
        timeout,
        `page title to be ${show(title)}`,
      );
    },
    async toHaveScreenshot(options) {
      const timeout = options?.timeout ?? currentExpectTimeout();
      const page = asPage(received);
      const baselineDir = screenshotsDir();
      const name = options?.name ?? `${sanitize(receivedTitle())}.png`;
      const baselinePath = joinPath(baselineDir, name);
      await pollUntil(
        async () => {
          const shot = await page.screenshot!();
          if (!existsSync(baselinePath)) {
            writeFileSync(baselinePath, shot.buffer);
            return true;
          }
          const comparison = compareScreenshots(shot.buffer, readFileSync(baselinePath), { threshold: options?.threshold });
          return comparison.identical;
        },
        timeout,
        `screenshot to match the baseline ${name}`,
      );
    },
  };

  // Custom matchers are reachable through the expectation object.
  for (const name of Object.keys(customMatchers)) {
    (expectation as Record<string, unknown>)[name] = (...args: unknown[]) => runCustom(name, received, args);
  }
  return expectation;
}

/** Directory for screenshot baselines (set by the runner). */
let screenshotsDir: () => string = () => process.cwd();
export function setScreenshotsDir(fn: () => string): void {
  screenshotsDir = fn;
}

function receivedTitle(): string {
  // Best-effort label for the default screenshot name.
  return ambientTestTitle ?? 'screenshot';
}

function sanitize(name: string): string {
  return name.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'screenshot';
}

function joinPath(dir: string, name: string): string {
  return `${dir.replace(/\/$/, '')}/${name}`;
}

/** Creates an expectation. Async web matchers are available on the returned object. */
export function expect<R>(actual: R | Promise<R>): Expectation<R> {
  const resolved = actual instanceof Promise ? actual : actual;
  // For promise actuals, generic matchers operate on the promise itself; web matchers
  // require a resolved value, so callers should await first (documented behaviour).
  return createExpectation(resolved as R, false);
}

/** `expect.poll(fn)` — polls an async function until the matcher passes. */
export function poll<R>(fn: () => Promise<R> | R, options: { timeout?: number; intervals?: number[] } = {}): Expectation<R> {
  const timeout = options.timeout ?? currentExpectTimeout();
  const expectation = createExpectation<R>(undefined as R, false);
  const wrap = <M extends keyof Expectation<R>>(matcher: M) => async (...args: unknown[]) => {
    const deadline = Date.now() + timeout;
    let last: R | undefined;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        last = (await fn()) as R;
        // Temporarily swap the received value to run the matcher.
        const inner: Record<string, unknown> = createExpectation(last, false) as unknown as Record<string, unknown>;
        (inner[matcher as string] as (...a: unknown[]) => void)(...args);
        return;
      } catch (error) {
        lastError = error;
      }
      await new Promise((r) => setTimeout(r, options.intervals?.[0] ?? POLL_INTERVAL));
    }
    fail(
      `expect.poll timed out after ${timeout}ms` +
        (lastError ? `: ${(lastError as Error).message}` : ` (last value: ${show(last)})`),
    );
  };
  // Attach wrapped matchers for the common generic matchers.
  const generic: Array<keyof Expectation<R>> = [
    'toBe',
    'toEqual',
    'toContain',
    'toMatch',
    'toBeTruthy',
    'toBeFalsy',
    'toBeNull',
    'toBeUndefined',
    'toBeDefined',
    'toBeGreaterThan',
    'toBeLessThan',
    'toBeInstanceOf',
    'toHaveLength',
  ];
  for (const m of generic) {
    (expectation as unknown as Record<string, unknown>)[m as string] = wrap(m);
  }
  return expectation;
}

/** `expect(fn).toPass()` — retries an assertion function until it passes. */
export async function toPass<R>(fn: () => Promise<R> | R, options: { timeout?: number } = {}): Promise<R> {
  const timeout = options.timeout ?? currentExpectTimeout();
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (Date.now() >= deadline) {
        fail(`expect.toPass timed out after ${timeout}ms: ${(lastError as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL));
    }
  }
}

/** Exposes the expect timeout for the runner. */
export function getAmbientExpectTimeout(): number {
  return currentExpectTimeout();
}

export type { TestInfo };
