import { AmbiguousElementError, BashirWebError, ElementNotFoundError, InteractionError, TimeoutError, ValidationError } from '@dream_engine/core';
import type { BoundingBox, ElementState, LocatorAdapter, ScreenshotOptions } from './adapter/types.js';
import { by, type ByRoleOptions, type ByTextOptions, type AriaRole } from './selectors.js';

/** Something that resolves selectors: a page or a frame adapter. */
export interface LocatorScope {
  locator(selector: string): LocatorAdapter;
}

/** Hooks the owning page provides so locator actions behave like page actions. */
export interface LocatorHost {
  readonly pageId: string;
  readonly defaultTimeout: () => number;
  /** Throws when the page or its session cannot be used. */
  assertUsable(): void;
  /** Classifies the element and requires approval when the action looks consequential. */
  guard(action: string, selector: string, locator: LocatorAdapter, activationKey?: string): Promise<void>;
  /** Whether locator actions are approval-guarded by default (config `security.approval.guardSelectors`). */
  readonly guardByDefault: () => boolean;
  emit(event: 'element:clicked' | 'element:filled', target: string): void;
  emitFailure(action: string, target: string, error: string): void;
  /** Validates upload paths against the allowed directories. */
  validateUploads(files: string[]): string[];
  testIdAttribute(): string;
  /** Throws when `security.codeExecution` is false (evaluate/evaluateAll). */
  assertCodeExecution?(api: string): void;
}

export interface LocatorFilterOptions {
  hasText?: string | RegExp;
  hasNotText?: string | RegExp;
  /** Keep elements that contain a match for this locator (resolved relative to each element). */
  has?: BashirLocator;
  hasNot?: BashirLocator;
  visible?: boolean;
}

export interface LocatorActionOptions {
  timeout?: number;
  /** Require approval when the element looks consequential (purchase, delete, publish, ...). */
  guardConsequential?: boolean;
}

const GUARDED = new Set(['click', 'dblclick', 'tap', 'press', 'check', 'uncheck', 'setChecked', 'dispatchEvent']);
const ENTER_FRAME = 'internal:control=enter-frame';

/** Converts Playwright's untyped errors into BashirWeb's typed errors. */
export function toLocatorError(error: unknown, action: string, selector: string): Error {
  if (error instanceof BashirWebError) return error;
  const e = error as Error;
  const message = (e?.message ?? String(error)).split('\n')[0] ?? '';
  const details = { selector, action };
  if (/strict mode violation/i.test(message)) {
    const count = /resolved to (\d+) elements/.exec(e.message)?.[1];
    return new AmbiguousElementError(`Selector "${selector}" matches ${count ?? 'several'} elements; narrow it or use first()/nth()`, {
      cause: error,
      details: { ...details, ...(count ? { count: Number(count) } : {}) },
    });
  }
  if (e?.name === 'TimeoutError' || /Timeout \d+ms exceeded/.test(message))
    return new TimeoutError(`${action} on "${selector}" timed out`, { cause: error, details });
  if (/Element is not attached|element\(s\) not found|No element/i.test(message))
    return new ElementNotFoundError(`No element matches selector "${selector}"`, { cause: error, details });
  return new InteractionError(`${action} on "${selector}" failed: ${message}`, { cause: error, details });
}

/**
 * A lazy, re-resolving element query with Playwright's locator semantics: strict (actions throw
 * `AmbiguousElementError` when several elements match), auto-waiting, and composable with
 * `filter`, `and`, `or`, `nth`, `getBy*` and `frameLocator`.
 *
 * It also implements the engine-neutral `LocatorAdapter` interface, so existing code that used
 * `page.locator()` results keeps working.
 */
/** Engine locators behind BashirLocators; module-private so callers can't bypass guards and gates. */
const RAW = new WeakMap<object, LocatorAdapter>();

/** @internal Returns the engine-level locator for a BashirLocator (or the adapter itself). */
export function unwrapLocator(locator: LocatorAdapter): LocatorAdapter {
  return RAW.get(locator) ?? locator;
}

export class BashirLocator implements LocatorAdapter {
  private readonly rawLocator: LocatorAdapter;

  constructor(
    private readonly scope: LocatorScope,
    readonly selector: string,
    private readonly host: LocatorHost,
  ) {
    if (typeof selector !== 'string' || !selector.trim()) throw new ValidationError('Selector must be a non-empty string');
    this.rawLocator = scope.locator(selector);
    RAW.set(this, this.rawLocator);
  }

  private derive(selector: string): BashirLocator {
    return new BashirLocator(this.scope, selector, this.host);
  }

  // ---- composition --------------------------------------------------------------------------

  /** Finds `selector` (or the elements of another locator) inside the matched elements. */
  locator(selectorOrLocator: string | BashirLocator, options: LocatorFilterOptions = {}): BashirLocator {
    const inner = typeof selectorOrLocator === 'string' ? selectorOrLocator : selectorOrLocator.selector;
    const base = this.derive(`${this.selector} >> ${inner}`);
    return Object.keys(options).length ? base.filter(options) : base;
  }

  getByRole(role: AriaRole | (string & {}), options: ByRoleOptions = {}): BashirLocator {
    return this.locator(by.role(role, options));
  }
  getByText(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.text(text, options));
  }
  getByLabel(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.label(text, options));
  }
  getByPlaceholder(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.placeholder(text, options));
  }
  getByAltText(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.altText(text, options));
  }
  getByTitle(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.title(text, options));
  }
  getByTestId(id: string | RegExp): BashirLocator {
    return this.locator(testIdSelector(id, this.host.testIdAttribute()));
  }

  /** Narrows the matches by text, by descendants (`has`/`hasNot`) or by visibility. */
  filter(options: LocatorFilterOptions): BashirLocator {
    const { has, hasNot, ...rest } = options;
    for (const [k, v] of [
      ['has', has],
      ['hasNot', hasNot],
    ] as const)
      if (v !== undefined && !(v instanceof BashirLocator)) throw new ValidationError(`filter({ ${k} }) needs a locator`);
    return this.derive(
      by.filter(this.selector, {
        ...rest,
        ...(has ? { has: has.selector } : {}),
        ...(hasNot ? { hasNot: hasNot.selector } : {}),
      }),
    );
  }

  /** Elements that match both this locator and `other`. */
  and(other: BashirLocator): BashirLocator {
    return this.derive(by.and(this.selector, other.selector));
  }
  /** Elements that match either this locator or `other`. */
  or(other: BashirLocator): BashirLocator {
    return this.derive(by.or(this.selector, other.selector));
  }
  first(): BashirLocator {
    return this.derive(by.first(this.selector));
  }
  last(): BashirLocator {
    return this.derive(by.last(this.selector));
  }
  nth(index: number): BashirLocator {
    return this.derive(by.nth(this.selector, index));
  }
  /** One locator per element currently matched (does not wait). */
  async all(): Promise<BashirLocator[]> {
    const n = await this.count();
    return Array.from({ length: n }, (_, i) => this.nth(i));
  }

  /** Locator for an iframe inside the matched elements. */
  frameLocator(selector: string): BashirFrameLocator {
    return new BashirFrameLocator(this.scope, `${this.selector} >> ${selector}`, this.host);
  }
  /** Treats the matched `<iframe>` as a frame and locates inside it. */
  contentFrame(): BashirFrameLocator {
    return new BashirFrameLocator(this.scope, this.selector, this.host);
  }

  // ---- actions ------------------------------------------------------------------------------

  private async run<T>(action: string, options: LocatorActionOptions, fn: (timeout: number) => Promise<T>, activationKey?: string): Promise<T> {
    this.host.assertUsable();
    const timeout = options.timeout ?? this.host.defaultTimeout();
    const guard = options.guardConsequential ?? this.host.guardByDefault();
    try {
      if (guard && GUARDED.has(action)) await this.host.guard(action, this.selector, this.rawLocator, activationKey);
      return await fn(timeout);
    } catch (error) {
      const e = toLocatorError(error, action, this.selector);
      this.host.emitFailure(action, this.selector, e.message);
      throw e;
    }
  }

  async click(
    options: LocatorActionOptions & {
      button?: 'left' | 'right' | 'middle';
      clickCount?: number;
      force?: boolean;
      position?: { x: number; y: number };
      modifiers?: Array<'Alt' | 'Control' | 'Meta' | 'Shift'>;
    } = {},
  ): Promise<void> {
    const { timeout: _t, guardConsequential: _g, ...rest } = options;
    await this.run('click', options, (timeout) => this.rawLocator.click({ ...rest, timeout }));
    this.host.emit('element:clicked', this.selector);
  }
  async dblclick(options: LocatorActionOptions = {}): Promise<void> {
    await this.run('dblclick', options, (timeout) => this.rawLocator.dblclick({ timeout }));
    this.host.emit('element:clicked', this.selector);
  }
  async hover(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('hover', options, (timeout) => this.rawLocator.hover({ timeout }));
  }
  async tap(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('tap', options, (timeout) => this.rawLocator.tap({ timeout }));
  }
  async focus(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('focus', options, (timeout) => this.rawLocator.focus({ timeout }));
  }
  async blur(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('blur', options, (timeout) => this.rawLocator.blur({ timeout }));
  }
  async fill(value: string, options: LocatorActionOptions = {}): Promise<void> {
    if (typeof value !== 'string') throw new ValidationError('fill() value must be a string');
    await this.run('fill', options, (timeout) => this.rawLocator.fill(value, { timeout }));
    this.host.emit('element:filled', this.selector);
  }
  async clear(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('clear', options, (timeout) => this.rawLocator.clear({ timeout }));
  }
  /** Deprecated in Playwright in favour of `pressSequentially` or `fill`. */
  async type(text: string, options: LocatorActionOptions & { delay?: number } = {}): Promise<void> {
    return this.run('type', options, (timeout) => this.rawLocator.type(text, { delay: options.delay ?? 0, timeout }));
  }
  /** Types text key by key (fires keydown/keypress/keyup per character). */
  async pressSequentially(text: string, options: LocatorActionOptions & { delay?: number } = {}): Promise<void> {
    return this.run('pressSequentially', options, (timeout) => this.rawLocator.pressSequentially(text, { delay: options.delay ?? 0, timeout }));
  }
  async press(key: string, options: LocatorActionOptions = {}): Promise<void> {
    return this.run('press', options, (timeout) => this.rawLocator.press(key, { timeout }), key);
  }
  async check(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('check', options, (timeout) => this.rawLocator.check({ timeout }));
  }
  async uncheck(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('uncheck', options, (timeout) => this.rawLocator.uncheck({ timeout }));
  }
  async setChecked(checked: boolean, options: LocatorActionOptions = {}): Promise<void> {
    return this.run('setChecked', options, (timeout) => this.rawLocator.setChecked(checked, { timeout }));
  }
  /**
   * Selects options by value or label (strings), or by `{ value }`, `{ label }`, `{ index }`.
   * Returns the selected values.
   */
  async selectOption(
    values: string | string[] | Array<{ value?: string; label?: string; index?: number }>,
    options: LocatorActionOptions = {},
  ): Promise<string[]> {
    const list = (Array.isArray(values) ? values : [values]).map((v) => (typeof v === 'string' ? { value: v } : v));
    return this.run('selectOption', options, async (timeout) => {
      try {
        return await this.rawLocator.selectOption(list, { timeout: Math.min(timeout, 2000) });
      } catch (error) {
        // Playwright matches a plain string against value *or* label; mirror that.
        if (!list.every((v) => 'value' in v && Object.keys(v).length === 1)) throw error;
        return this.rawLocator.selectOption(
          list.map((v) => ({ label: v.value! })),
          { timeout },
        );
      }
    });
  }
  async selectText(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('selectText', options, (timeout) => this.rawLocator.selectText({ timeout }));
  }
  /** Sets the files of an `<input type=file>`. Paths must be inside `security.uploads.allowedDirs`. */
  async setInputFiles(files: string | string[], options: LocatorActionOptions = {}): Promise<void> {
    let list: string[];
    try {
      list = this.host.validateUploads(Array.isArray(files) ? files : [files]);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.run('setInputFiles', options, (timeout) => this.rawLocator.setInputFiles(list, { timeout }));
  }
  /** Drags this element onto `target` (mouse down, move, up). */
  async dragTo(target: BashirLocator | LocatorAdapter, options: LocatorActionOptions = {}): Promise<void> {
    const t = unwrapLocator(target);
    return this.run('dragTo', options, (timeout) => this.rawLocator.dragTo(t, { timeout }));
  }
  async dispatchEvent(type: string, eventInit: Record<string, unknown> = {}, options: LocatorActionOptions = {}): Promise<void> {
    if (typeof type !== 'string' || !type) return Promise.reject(new ValidationError('Event type must be a non-empty string'));
    return this.run('dispatchEvent', options, (timeout) => this.rawLocator.dispatchEvent(type, eventInit, { timeout }));
  }
  async drop(payload: { files?: string[]; data?: Record<string, string> }, options: LocatorActionOptions = {}): Promise<void> {
    let files: string[] | undefined;
    try {
      files = payload.files ? this.host.validateUploads(payload.files) : undefined;
    } catch (error) {
      return Promise.reject(error);
    }
    return this.run('drop', options, (timeout) => this.rawLocator.drop({ ...payload, ...(files ? { files } : {}) }, { timeout }));
  }
  async scrollIntoView(options: LocatorActionOptions = {}): Promise<void> {
    return this.run('scrollIntoView', options, (timeout) => this.rawLocator.scrollIntoView({ timeout }));
  }
  /** Playwright name for `scrollIntoView`. */
  async scrollIntoViewIfNeeded(options: LocatorActionOptions = {}): Promise<void> {
    return this.scrollIntoView(options);
  }
  async highlight(): Promise<void> {
    return this.rawLocator.highlight();
  }

  // ---- queries ------------------------------------------------------------------------------

  async count(): Promise<number> {
    return this.rawLocator.count();
  }
  /** Waits for the element to reach a state (default `visible`). */
  async waitFor(options: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number } = {}): Promise<void> {
    return this.run('waitFor', options, (timeout) => this.rawLocator.waitFor({ state: options.state ?? 'visible', timeout }));
  }
  async textContent(options: { timeout?: number } = {}): Promise<string | null> {
    return this.run('textContent', options, (timeout) => this.rawLocator.textContent({ timeout }));
  }
  async innerText(options: { timeout?: number } = {}): Promise<string> {
    return this.run('innerText', options, (timeout) => this.rawLocator.innerText({ timeout }));
  }
  async innerHTML(options: { timeout?: number } = {}): Promise<string> {
    return this.run('innerHTML', options, (timeout) => this.rawLocator.innerHTML({ timeout }));
  }
  async inputValue(options: { timeout?: number } = {}): Promise<string> {
    return this.run('inputValue', options, (timeout) => this.rawLocator.inputValue({ timeout }));
  }
  async getAttribute(name: string, options: { timeout?: number } = {}): Promise<string | null> {
    return this.run('getAttribute', options, (timeout) => this.rawLocator.getAttribute(name, { timeout }));
  }
  async allTextContents(): Promise<string[]> {
    return this.rawLocator.allTextContents();
  }
  async allInnerTexts(): Promise<string[]> {
    return this.rawLocator.allInnerTexts();
  }
  async boundingBox(options: { timeout?: number } = {}): Promise<BoundingBox | null> {
    return this.run('boundingBox', options, (timeout) => this.rawLocator.boundingBox({ timeout }));
  }
  async screenshot(options: Omit<ScreenshotOptions, 'fullPage' | 'clip'> = {}): Promise<Buffer> {
    const opts = options.mask ? { ...options, mask: options.mask.map((m) => unwrapLocator(m)) } : options;
    return this.run('screenshot', options, (timeout) => this.rawLocator.screenshot({ ...opts, timeout }));
  }
  async ariaSnapshot(options: { timeout?: number } = {}): Promise<string> {
    return this.run('ariaSnapshot', options, (timeout) => this.rawLocator.ariaSnapshot({ timeout }));
  }
  /** Element state snapshot without waiting (first match). */
  async state(): Promise<ElementState> {
    return this.rawLocator.state();
  }
  /** Does not wait; false when nothing matches. Throws `AmbiguousElementError` when several match. */
  async isVisible(): Promise<boolean> {
    return this.is('visible');
  }
  async isHidden(): Promise<boolean> {
    return this.is('hidden');
  }
  async isEnabled(options: { timeout?: number } = {}): Promise<boolean> {
    return this.is('enabled', options);
  }
  async isDisabled(options: { timeout?: number } = {}): Promise<boolean> {
    return this.is('disabled', options);
  }
  async isEditable(options: { timeout?: number } = {}): Promise<boolean> {
    return this.is('editable', options);
  }
  async isChecked(options: { timeout?: number } = {}): Promise<boolean> {
    return this.is('checked', options);
  }
  async is(state: 'visible' | 'hidden' | 'enabled' | 'disabled' | 'editable' | 'checked', options: { timeout?: number } = {}): Promise<boolean> {
    return this.run(`is${state[0]!.toUpperCase()}${state.slice(1)}`, options, (timeout) => this.rawLocator.is(state, { timeout }));
  }
  /** Runs `fn` with the matched element in the page (local only: executes code). */
  async evaluate<R, A>(fn: (element: Element, arg: A) => R | Promise<R>, arg: A): Promise<R> {
    this.host.assertCodeExecution?.('locator.evaluate');
    return this.rawLocator.evaluate(fn, arg);
  }
  /** Runs `fn` with all matched elements (local only). */
  async evaluateAll<R, A>(fn: (elements: Element[], arg: A) => R | Promise<R>, arg: A): Promise<R> {
    this.host.assertCodeExecution?.('locator.evaluateAll');
    return this.rawLocator.evaluateAll(fn, arg);
  }

  toString(): string {
    return `BashirLocator(${this.selector})`;
  }
}

/** Locates elements inside an iframe (Playwright's `FrameLocator`). */
export class BashirFrameLocator {
  constructor(
    private readonly scope: LocatorScope,
    /** Selector of the `<iframe>` element(s). */
    readonly frameSelector: string,
    private readonly host: LocatorHost,
  ) {
    if (typeof frameSelector !== 'string' || !frameSelector.trim()) throw new ValidationError('Frame selector must be a non-empty string');
  }

  locator(selectorOrLocator: string | BashirLocator, options: LocatorFilterOptions = {}): BashirLocator {
    const inner = typeof selectorOrLocator === 'string' ? selectorOrLocator : selectorOrLocator.selector;
    const loc = new BashirLocator(this.scope, `${this.frameSelector} >> ${ENTER_FRAME} >> ${inner}`, this.host);
    return Object.keys(options).length ? loc.filter(options) : loc;
  }
  getByRole(role: AriaRole | (string & {}), options: ByRoleOptions = {}): BashirLocator {
    return this.locator(by.role(role, options));
  }
  getByText(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.text(text, options));
  }
  getByLabel(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.label(text, options));
  }
  getByPlaceholder(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.placeholder(text, options));
  }
  getByAltText(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.altText(text, options));
  }
  getByTitle(text: string | RegExp, options: ByTextOptions = {}): BashirLocator {
    return this.locator(by.title(text, options));
  }
  getByTestId(id: string | RegExp): BashirLocator {
    return this.locator(testIdSelector(id, this.host.testIdAttribute()));
  }
  frameLocator(selector: string): BashirFrameLocator {
    return new BashirFrameLocator(this.scope, `${this.frameSelector} >> ${ENTER_FRAME} >> ${selector}`, this.host);
  }
  first(): BashirFrameLocator {
    return new BashirFrameLocator(this.scope, by.first(this.frameSelector), this.host);
  }
  last(): BashirFrameLocator {
    return new BashirFrameLocator(this.scope, by.last(this.frameSelector), this.host);
  }
  nth(index: number): BashirFrameLocator {
    return new BashirFrameLocator(this.scope, by.nth(this.frameSelector, index), this.host);
  }
  /** Locator for the `<iframe>` element itself. */
  owner(): BashirLocator {
    return new BashirLocator(this.scope, this.frameSelector, this.host);
  }
}

/** `getByTestId` selector honouring the configured attribute; a RegExp matches the attribute value. */
export function testIdSelector(id: string | RegExp, attribute: string): string {
  try {
    return by.testId(id, attribute);
  } catch (error) {
    throw new ValidationError((error as Error).message);
  }
}
