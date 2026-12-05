import {
  AmbiguousElementError,
  ElementNotFoundError,
  InteractionError,
  ValidationError,
  normalizeText,
  redactUrl,
  toBashirWebError,
  type BashirWebError,
} from '@dream_engine/core';
import { classifyAction, validateUploadPath, type ConsequentialCategory } from '@dream_engine/security';
import type { FrameAdapter, LocatorAdapter, PageAdapter } from '../adapter/types.js';
import type { ActionResult, BrowserServices } from '../types.js';
import { scanDocument, scanForms, type ScanResult, type ScannedElement, type ScannedForm } from './dom-scan.js';
import {
  describeCandidate,
  parseTarget,
  rankCandidates,
  resolveCandidates,
  textMatchScore,
  type RankedCandidate,
  type SmartAction,
  type Target,
  type TargetSpec,
} from './ranking.js';
import { fingerprintOf, type ElementFingerprint } from './recovery.js';

/** Serializable description of a located element. */
export interface SmartElement {
  ref: string;
  role: string;
  name: string;
  tag: string;
  type: string;
  value: string;
  checked: boolean | null;
  visible: boolean;
  enabled: boolean;
  editable: boolean;
  bbox: { x: number; y: number; width: number; height: number };
  selector: string;
  xpath: string;
  frameUrl: string;
  landmark: string;
  container: string;
  score: number;
  reasons: string[];
  options: Array<{ value: string; label: string; selected: boolean }>;
}

export interface SmartOptions {
  timeout?: number;
  /** Include hidden elements as candidates (default false). */
  includeHidden?: boolean;
  /** Override the minimum match score (default 0.45). */
  minScore?: number;
}

export interface FormField {
  key: string;
  label: string;
  kind:
    | 'text'
    | 'email'
    | 'password'
    | 'number'
    | 'date'
    | 'time'
    | 'datetime'
    | 'month'
    | 'week'
    | 'tel'
    | 'url'
    | 'search'
    | 'textarea'
    | 'select'
    | 'multiselect'
    | 'checkbox'
    | 'radio-group'
    | 'file'
    | 'range'
    | 'color'
    | 'custom';
  ref: string;
  name: string;
  id: string;
  type: string;
  role: string;
  required: boolean;
  disabled: boolean;
  readonly: boolean;
  visible: boolean;
  value: string;
  checked: boolean | null;
  placeholder: string;
  autocomplete: string;
  description: string;
  options: Array<{ value: string; label: string; selected: boolean; ref?: string }>;
}

export interface FormInfo {
  index: number;
  label: string;
  name: string;
  id: string;
  action: string;
  method: string;
  fields: FormField[];
  submitButtons: Array<{ ref: string; name: string; consequential: boolean; categories: ConsequentialCategory[] }>;
}

export interface PageInspection {
  url: string;
  title: string;
  viewport: ScanResult['viewport'];
  documentSize: ScanResult['documentSize'];
  counts: { interactive: number; links: number; buttons: number; inputs: number; forms: number; frames: number };
  elements: Array<{
    ref: string;
    role: string;
    name: string;
    tag: string;
    type: string;
    visible: boolean;
    enabled: boolean;
    inViewport: boolean;
    landmark: string;
    selector: string;
    value?: string;
    href?: string;
  }>;
  headings: Array<{ level: number; text: string }>;
  landmarks: string[];
  forms: Array<{ index: number; label: string; fieldCount: number; method: string }>;
}

export interface FillFormOptions {
  /** Which form to fill: index, or a target matching the form label. Defaults to the only/first form with matching fields. */
  form?: number | string;
  /** Submit after filling. `true` uses the form's submit button; a target picks a specific button. Requires approval. */
  submit?: boolean | Target;
  /** Only validate the mapping; do not fill. */
  dryRun?: boolean;
  timeout?: number;
}

export interface FillFormResult {
  form: { index: number; label: string };
  mapping: Array<{ key: string; field: string; ref: string; kind: FormField['kind']; score: number }>;
  filled: string[];
  warnings: string[];
  submitted: boolean;
  dryRun: boolean;
}

/** Host interface implemented by BashirPage. */
export interface SmartHost {
  readonly id: string;
  readonly adapter: PageAdapter;
  readonly services: BrowserServices;
}

interface ScanSnapshot {
  elements: ScannedElement[];
  frames: Map<number, FrameAdapter>;
  main: ScanResult;
  nearAnchors: ScanResult['nearAnchors'];
}

let scanCounter = 0;

function toSmartElement(c: RankedCandidate, frameUrl: string): SmartElement {
  const e = c.element;
  return {
    ref: e.ref,
    role: e.role,
    name: e.name,
    tag: e.tag,
    type: e.type,
    value: e.value,
    checked: e.checked,
    visible: e.visible,
    enabled: e.enabled,
    editable: e.editable,
    bbox: e.bbox,
    selector: e.cssPath,
    xpath: e.xpath,
    frameUrl,
    landmark: e.landmark,
    container: e.container,
    score: c.score,
    reasons: c.reasons,
    options: e.options.map((o) => ({ value: o.value, label: o.label, selected: o.selected })),
  };
}

function targetLabel(target: Target | SmartElement): string {
  if (typeof target === 'string') return target;
  if ('ref' in target) return target.name || target.ref;
  return target.text;
}

function fieldKind(el: ScannedElement): FormField['kind'] {
  if (el.tag === 'select') return el.multiple ? 'multiselect' : 'select';
  if (el.tag === 'textarea') return 'textarea';
  if (el.role === 'checkbox' || el.role === 'switch') return 'checkbox';
  if (el.tag === 'input') {
    switch (el.type) {
      case 'email':
      case 'password':
      case 'number':
      case 'date':
      case 'time':
      case 'month':
      case 'week':
      case 'tel':
      case 'url':
      case 'search':
      case 'file':
      case 'range':
      case 'color':
        return el.type;
      case 'datetime-local':
        return 'datetime';
      default:
        return 'text';
    }
  }
  if (el.role === 'combobox' || el.role === 'listbox') return 'select';
  if (el.role === 'textbox' || el.role === 'searchbox') return 'text';
  return 'custom';
}

const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'switch', 'radio', 'slider', 'spinbutton']);

/**
 * Deterministic, AI-free smart interaction: find elements by describing them, act on them,
 * inspect and fill forms. Ambiguous matches are reported, never guessed.
 */
export class SmartInteraction {
  private lastScan: ScanSnapshot | null = null;

  constructor(private readonly host: SmartHost) {}

  private get timeout(): number {
    return this.host.services.config.browser.timeout;
  }

  /** Scans the page (all frames) and returns raw element descriptors. */
  async scan(options: { includeHidden?: boolean; includeNonInteractive?: boolean; near?: string | null } = {}): Promise<ScanSnapshot> {
    const scanId = `s${(++scanCounter).toString(36)}`;
    const frames = this.host.adapter.frames().filter((f) => !f.isDetached());
    const frameMap = new Map<number, FrameAdapter>();
    const elements: ScannedElement[] = [];
    let main: ScanResult | null = null;
    let nearAnchors: ScanResult['nearAnchors'] = [];
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i]!;
      try {
        const result = await frame.evaluate(scanDocument, {
          scanId: `${scanId}f${i}`,
          includeHidden: options.includeHidden ?? false,
          includeNonInteractive: options.includeNonInteractive ?? false,
          near: options.near ?? null,
          maxElements: 3000,
          only: null,
        });
        frameMap.set(i, frame);
        for (const el of result.elements) {
          el.frameIndex = i;
          elements.push(el);
        }
        if (frame.isMain()) {
          main = result;
          nearAnchors = result.nearAnchors;
        }
      } catch (error) {
        if (frame.isMain()) throw toBashirWebError(error);
        this.host.services.logger.debug('frame scan skipped', { frame: redactUrl(frame.url()), error: (error as Error).message });
      }
    }
    if (!main) throw new InteractionError('Could not scan the main frame');
    this.lastScan = { elements, frames: frameMap, main, nearAnchors };
    return this.lastScan;
  }

  private locatorFor(snapshot: ScanSnapshot, el: ScannedElement): LocatorAdapter {
    const frame = snapshot.frames.get(el.frameIndex) ?? this.host.adapter.mainFrame();
    return frame.locator(`[data-bw-ref="${el.ref}"]`);
  }

  private frameUrl(snapshot: ScanSnapshot, el: ScannedElement): string {
    return redactUrl(snapshot.frames.get(el.frameIndex)?.url() ?? this.host.adapter.url());
  }

  private async locate(
    target: Target | SmartElement,
    action: SmartAction,
    options: SmartOptions = {},
  ): Promise<{ snapshot: ScanSnapshot; candidate: RankedCandidate; spec: TargetSpec }> {
    if (typeof target === 'object' && 'ref' in target) {
      const snapshot = this.lastScan && this.lastScan.elements.some((e) => e.ref === target.ref) ? this.lastScan : await this.scan({ includeHidden: true });
      const el = snapshot.elements.find((e) => e.ref === target.ref);
      if (!el) throw new ElementNotFoundError(`Element reference ${target.ref} is stale; find the element again`, { details: { ref: target.ref } });
      return { snapshot, candidate: { element: el, score: 1, match: null, reasons: ['explicit reference'] }, spec: { text: target.name } };
    }
    const spec = parseTarget(target);
    if (!spec.text) throw new ValidationError('Target description must not be empty');
    const deadline = Date.now() + (options.timeout ?? this.timeout);
    let lastError: BashirWebError | null = null;
    // Poll until the element appears (dynamic pages) or the timeout elapses.
    for (;;) {
      const snapshot = await this.scan({ includeHidden: options.includeHidden ?? false, near: spec.near ?? null });
      const ranked = rankCandidates(spec, snapshot.elements, { action, minScore: options.minScore ?? 0.45, nearAnchors: snapshot.nearAnchors });
      const resolution = resolveCandidates(spec, ranked);
      if (resolution.status === 'resolved' && resolution.candidate) {
        const c = resolution.candidate;
        this.host.services.events.emit('element:found', {
          pageId: this.host.id,
          query: spec.text,
          ref: c.element.ref,
          role: c.element.role,
          name: c.element.name,
          score: c.score,
        });
        return { snapshot, candidate: c, spec };
      }
      if (resolution.status === 'ambiguous') {
        throw new AmbiguousElementError(resolution.reason, {
          details: { target: spec.text, candidates: resolution.candidates.slice(0, 6).map(describeCandidate) },
          hint: 'Refine the description, e.g. { text, within: "Login form" }, { text, role: "button" }, { text, exact: true } or { text, index: 0 }.',
        });
      }
      lastError = new ElementNotFoundError(`No element matches "${spec.text}"${spec.role ? ` (role ${spec.role})` : ''}`, {
        details: {
          target: spec.text,
          action,
          nearMisses: rankCandidates(spec, snapshot.elements, { action, minScore: 0.2 }).slice(0, 5).map(describeCandidate),
        },
        hint: 'Use page.smart.inspect() to list interactive elements and their accessible names.',
      });
      if (Date.now() + 250 > deadline) throw lastError;
      await this.host.adapter.waitForTimeout(250);
    }
  }

  /** Finds a single element by description. Throws ElementNotFoundError or AmbiguousElementError. */
  async find(target: Target, options: SmartOptions = {}): Promise<SmartElement> {
    const { snapshot, candidate } = await this.locate(target, 'any', options);
    return toSmartElement(candidate, this.frameUrl(snapshot, candidate.element));
  }

  /** Returns every candidate ranked by score (no ambiguity error). */
  async findAll(target: Target, options: SmartOptions & { action?: SmartAction } = {}): Promise<SmartElement[]> {
    const spec = parseTarget(target);
    const snapshot = await this.scan({ includeHidden: options.includeHidden ?? false, near: spec.near ?? null });
    return rankCandidates(spec, snapshot.elements, {
      action: options.action ?? 'any',
      minScore: options.minScore ?? 0.45,
      nearAnchors: snapshot.nearAnchors,
    }).map((c) => toSmartElement(c, this.frameUrl(snapshot, c.element)));
  }

  /** Locator diagnostics: full ranking with reasons, resolution status and near misses. */
  async diagnose(
    target: Target,
    action: SmartAction = 'any',
  ): Promise<{ target: TargetSpec; status: string; reason: string; candidates: Array<Record<string, unknown>> }> {
    const spec = parseTarget(target);
    const snapshot = await this.scan({ includeHidden: true, near: spec.near ?? null });
    const ranked = rankCandidates(spec, snapshot.elements, { action, minScore: 0.15, nearAnchors: snapshot.nearAnchors });
    const visibleRanked = ranked.filter((c) => c.score >= 0.45);
    const resolution = resolveCandidates(spec, visibleRanked);
    return {
      target: spec,
      status: resolution.status,
      reason: resolution.reason,
      candidates: ranked.slice(0, 10).map((c) => ({ ...describeCandidate(c), reasons: c.reasons })),
    };
  }

  private async guard(action: string, el: ScannedElement, extra?: string): Promise<{ consequential: boolean; categories: ConsequentialCategory[] }> {
    const cls = classifyAction(el.name, el.text, el.value && el.type === 'submit' ? el.value : '', extra);
    if (cls.consequential) {
      await this.host.services.approvals.require({
        action,
        target: el.name || el.text || el.cssPath,
        url: redactUrl(this.host.adapter.url()),
        categories: cls.categories,
        reasons: cls.reasons,
      });
    }
    return { consequential: cls.consequential, categories: cls.categories };
  }

  /**
   * Performs an action on a located element; on failure, attempts controlled recovery by fingerprint.
   */
  private async perform(
    action: string,
    target: Target | SmartElement,
    smartAction: SmartAction,
    options: SmartOptions,
    run: (locator: LocatorAdapter, el: ScannedElement) => Promise<Record<string, unknown> | void>,
  ): Promise<ActionResult> {
    const started = Date.now();
    const label = targetLabel(target);
    const events = this.host.services.events;
    let snapshot: ScanSnapshot;
    let candidate: RankedCandidate;
    try {
      ({ snapshot, candidate } = await this.locate(target, smartAction, options));
    } catch (error) {
      events.emit('interaction:failed', { pageId: this.host.id, action, target: label, error: (error as Error).message });
      throw error;
    }
    const el = candidate.element;
    if (!el.enabled) {
      const err = new InteractionError(`Element "${el.name || label}" is disabled`, { details: { target: label, element: describeCandidate(candidate) } });
      events.emit('interaction:failed', { pageId: this.host.id, action, target: label, error: err.message });
      throw err;
    }
    const { consequential } = await this.guard(action, el);
    const fingerprint = fingerprintOf(el, this.host.adapter.url());
    const timeout = options.timeout ?? this.timeout;
    try {
      const details = await run(this.locatorFor(snapshot, el), el);
      return this.result(action, label, started, el, false, details ?? undefined);
    } catch (error) {
      const err = toBashirWebError(error, 'INTERACTION');
      if (err.code === 'APPROVAL_REQUIRED' || err.code === 'SECURITY' || err.code === 'VALIDATION') throw err;
      const recovered = await this.tryRecover(action, label, fingerprint, smartAction, consequential, timeout, run);
      if (recovered) return { ...recovered, duration: Date.now() - started };
      events.emit('interaction:failed', { pageId: this.host.id, action, target: label, error: err.message });
      throw new InteractionError(`${action} on "${el.name || label}" failed: ${err.message}`, {
        cause: error,
        details: { target: label, element: describeCandidate(candidate), recovery: this.host.services.recovery.history.at(-1) ?? null },
      });
    }
  }

  private async tryRecover(
    action: string,
    label: string,
    fingerprint: ElementFingerprint,
    smartAction: SmartAction,
    consequential: boolean,
    timeout: number,
    run: (locator: LocatorAdapter, el: ScannedElement) => Promise<Record<string, unknown> | void>,
  ): Promise<ActionResult | null> {
    const cfg = this.host.services.config.recovery;
    if (!cfg.enabled || cfg.maxAttempts < 1) return null;
    for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
      const snapshot = await this.scan();
      const decision = this.host.services.recovery.decide({
        target: label,
        action,
        url: redactUrl(this.host.adapter.url()),
        fingerprint,
        candidates: snapshot.elements,
        consequential,
      });
      if (!decision.accepted || !decision.element) return null;
      const el = decision.element;
      try {
        const details = await run(this.locatorFor(snapshot, el).nth(0), el);
        this.host.services.events.emit('locator:recovered', { pageId: this.host.id, target: label, confidence: decision.confidence, strategy: 'fingerprint' });
        return this.result(action, label, Date.now(), el, true, { ...(details ?? {}), recoveryConfidence: decision.confidence, attempt });
      } catch (error) {
        this.host.services.logger.debug('recovery attempt failed', { attempt, error: (error as Error).message, smartAction, timeout });
      }
    }
    return null;
  }

  private result(action: string, target: string, started: number, el: ScannedElement, recovered: boolean, details?: Record<string, unknown>): ActionResult {
    const r: ActionResult = {
      success: true,
      action,
      target,
      url: redactUrl(this.host.adapter.url()),
      duration: Date.now() - started,
      error: null,
      element: { ref: el.ref, role: el.role, name: el.name, selector: el.cssPath },
      recovered,
    };
    if (details && Object.keys(details).length) r.details = details;
    return r;
  }

  /** Clicks the element best matching the description. Consequential targets require approval. */
  async click(
    target: Target | SmartElement,
    options: SmartOptions & { button?: 'left' | 'right' | 'middle'; clickCount?: number } = {},
  ): Promise<ActionResult> {
    const result = await this.perform('click', target, 'click', options, async (loc) => {
      const opts: Parameters<LocatorAdapter['click']>[0] = { timeout: options.timeout ?? this.timeout };
      if (options.button) opts.button = options.button;
      if (options.clickCount) opts.clickCount = options.clickCount;
      await loc.click(opts);
    });
    this.host.services.events.emit('element:clicked', { pageId: this.host.id, target: targetLabel(target) });
    return result;
  }

  async doubleClick(target: Target | SmartElement, options: SmartOptions = {}): Promise<ActionResult> {
    return this.perform('doubleClick', target, 'click', options, async (loc) => loc.dblclick({ timeout: options.timeout ?? this.timeout }));
  }

  async hover(target: Target | SmartElement, options: SmartOptions = {}): Promise<ActionResult> {
    return this.perform('hover', target, 'hover', options, async (loc) => loc.hover({ timeout: options.timeout ?? this.timeout }));
  }

  /** Fills a text field (clearing it first) and verifies the resulting value. */
  async fill(target: Target | SmartElement, value: string, options: SmartOptions & { sensitive?: boolean } = {}): Promise<ActionResult> {
    if (typeof value !== 'string') throw new ValidationError('fill value must be a string');
    const result = await this.perform('fill', target, 'fill', options, async (loc, el) => {
      if (!el.editable && el.role !== 'combobox') throw new InteractionError(`Element "${el.name}" is not editable`);
      await loc.fill(value, { timeout: options.timeout ?? this.timeout });
      if (el.tag === 'input' || el.tag === 'textarea') {
        const actual = await loc.inputValue({ timeout: 2000 });
        if (actual !== value && !['number', 'date', 'time', 'color', 'range'].includes(el.type)) {
          throw new InteractionError('Value verification failed after fill (field may be reformatting input)', {
            details: { expectedLength: value.length, actualLength: actual.length },
          });
        }
      }
      return { verified: true, sensitive: options.sensitive ?? el.type === 'password' };
    });
    this.host.services.events.emit('element:filled', { pageId: this.host.id, target: targetLabel(target) });
    return result;
  }

  /** Types text key-by-key into an element (useful for autocomplete widgets). */
  async type(target: Target | SmartElement, text: string, options: SmartOptions & { delay?: number } = {}): Promise<ActionResult> {
    return this.perform('type', target, 'fill', options, async (loc) => {
      await loc.type(text, { delay: options.delay ?? 0, timeout: options.timeout ?? this.timeout });
    });
  }

  /** Presses a key with the element focused. */
  async press(target: Target | SmartElement, key: string, options: SmartOptions = {}): Promise<ActionResult> {
    return this.perform('press', target, 'any', options, async (loc, el) => {
      if (key === 'Enter' && el.formIndex >= 0) await this.guard('submit', el, 'submit');
      await loc.press(key, { timeout: options.timeout ?? this.timeout });
    });
  }

  /**
   * Selects option(s) in a native select, an ARIA combobox/listbox, or a radio group.
   * Options are matched by exact label, exact value, then unambiguous fuzzy label match.
   */
  async select(target: Target | SmartElement, value: string | string[], options: SmartOptions = {}): Promise<ActionResult> {
    const values = Array.isArray(value) ? value : [value];
    if (!values.length) throw new ValidationError('select requires at least one value');
    const timeout = options.timeout ?? this.timeout;
    try {
      return await this.perform('select', target, 'select', options, async (loc, el) => {
        if (el.tag === 'select') {
          const chosen = values.map((v) => matchOption(el.options, v));
          await loc.selectOption(
            chosen.map((o) => ({ value: o.value })),
            { timeout },
          );
          return { selected: chosen.map((o) => o.label) };
        }
        if (el.role === 'combobox' || el.role === 'listbox' || el.options.length) {
          if (el.tag === 'input' && el.options.length) {
            const o = matchOption(el.options, values[0]!);
            await loc.fill(o.value, { timeout });
            return { selected: [o.label] };
          }
          await loc.click({ timeout });
          const picked: string[] = [];
          for (const v of values) {
            const opt = await this.locate({ text: v, role: 'option' }, 'click', { timeout: Math.min(timeout, 5000) });
            await this.locatorFor(opt.snapshot, opt.candidate.element).click({ timeout });
            picked.push(opt.candidate.element.name);
          }
          return { selected: picked };
        }
        throw new InteractionError(`Element "${el.name}" (${el.role || el.tag}) is not selectable`);
      });
    } catch (error) {
      // Radio-group fallback: "Plan" → radio "Pro" inside a group labelled "Plan".
      if (typeof target === 'object' && 'ref' in target) throw error;
      const err = toBashirWebError(error);
      if (err.code !== 'ELEMENT_NOT_FOUND' && err.code !== 'INTERACTION') throw error;
      const spec = parseTarget(target);
      const radio = await this.locate({ text: values[0]!, role: 'radio', within: spec.text }, 'check', { ...options, timeout: Math.min(timeout, 2000) }).catch(
        () => null,
      );
      if (!radio) throw error;
      await this.guard('select', radio.candidate.element);
      await this.locatorFor(radio.snapshot, radio.candidate.element).check({ timeout });
      return this.result('select', targetLabel(target), Date.now(), radio.candidate.element, false, {
        selected: [radio.candidate.element.name],
        via: 'radio-group',
      });
    }
  }

  /** Checks a checkbox, switch or radio (no-op if already checked). */
  async check(target: Target | SmartElement, options: SmartOptions = {}): Promise<ActionResult> {
    return this.setChecked(target, true, options);
  }

  /** Unchecks a checkbox or switch (no-op if already unchecked). */
  async uncheck(target: Target | SmartElement, options: SmartOptions = {}): Promise<ActionResult> {
    return this.setChecked(target, false, options);
  }

  private async setChecked(target: Target | SmartElement, checked: boolean, options: SmartOptions): Promise<ActionResult> {
    const timeout = options.timeout ?? this.timeout;
    return this.perform(checked ? 'check' : 'uncheck', target, 'check', options, async (loc, el) => {
      if (el.tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
        if (checked) await loc.check({ timeout });
        else await loc.uncheck({ timeout });
      } else {
        if (el.checked !== checked) await loc.click({ timeout });
        const state = await loc.getAttribute('aria-checked', { timeout: 2000 });
        if (state !== null && (state === 'true') !== checked) throw new InteractionError('Checked state did not change');
      }
      return { checked };
    });
  }

  /** Uploads files into a file input. Files must be inside security.uploads.allowedDirs. */
  async uploadFile(target: Target | SmartElement, files: string | string[], options: SmartOptions = {}): Promise<ActionResult> {
    const list = (Array.isArray(files) ? files : [files]).map((f) => validateUploadPath(f, this.host.services.config.security.uploads.allowedDirs));
    return this.perform('upload', target, 'click', options, async (loc, el) => {
      if (el.type !== 'file') throw new InteractionError(`Element "${el.name}" is not a file input`);
      await loc.setInputFiles(list, { timeout: options.timeout ?? this.timeout });
      return { files: list.length };
    });
  }

  /** Summarises the page for humans and agents: interactive elements, headings, landmarks and forms. */
  async inspect(options: { limit?: number; includeHidden?: boolean } = {}): Promise<PageInspection> {
    const snapshot = await this.scan({ includeHidden: options.includeHidden ?? false });
    const headings = await this.host.adapter.evaluate(
      () =>
        Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'))
          .map((h) => ({ level: Number(h.tagName.slice(1)), text: (h.textContent ?? '').replace(/\s+/g, ' ').trim() }))
          .filter((h) => h.text)
          .slice(0, 100),
      null,
    );
    const forms = await this.host.adapter.evaluate(scanForms, undefined);
    const els = snapshot.elements;
    const limit = options.limit ?? 200;
    return {
      url: redactUrl(snapshot.main.url),
      title: snapshot.main.title,
      viewport: snapshot.main.viewport,
      documentSize: snapshot.main.documentSize,
      counts: {
        interactive: els.length,
        links: els.filter((e) => e.role === 'link').length,
        buttons: els.filter((e) => e.role === 'button').length,
        inputs: els.filter((e) => FIELD_ROLES.has(e.role)).length,
        forms: forms.length,
        frames: snapshot.frames.size,
      },
      elements: els.slice(0, limit).map((e) => {
        const item: PageInspection['elements'][number] = {
          ref: e.ref,
          role: e.role,
          name: e.name,
          tag: e.tag,
          type: e.type,
          visible: e.visible,
          enabled: e.enabled,
          inViewport: e.inViewport,
          landmark: e.landmark,
          selector: e.cssPath,
        };
        if (e.value && e.type !== 'password') item.value = e.value;
        if (e.href) item.href = redactUrl(e.href);
        return item;
      }),
      headings,
      landmarks: [...new Set(els.map((e) => e.landmark).filter(Boolean))],
      forms: forms.map((f) => ({
        index: f.index,
        label: f.label,
        method: f.method,
        fieldCount: els.filter((e) => e.formIndex === f.index && FIELD_ROLES.has(e.role)).length,
      })),
    };
  }

  /** Inspects all forms on the page. */
  async inspectForms(): Promise<FormInfo[]> {
    const snapshot = await this.scan();
    const forms = await this.host.adapter.evaluate(scanForms, undefined);
    const main = snapshot.elements.filter((e) => e.frameIndex === [...snapshot.frames.entries()].find(([, f]) => f.isMain())?.[0]);
    const groups: FormInfo[] = forms.map((f) =>
      this.buildForm(
        f,
        main.filter((e) => e.formIndex === f.index),
      ),
    );
    const loose = main.filter((e) => e.formIndex === -1 && FIELD_ROLES.has(e.role));
    if (loose.length) {
      groups.push(
        this.buildForm(
          { index: -1, label: 'Fields outside a <form>', name: '', id: '', action: '', method: 'none' },
          main.filter((e) => e.formIndex === -1),
        ),
      );
    }
    return groups.filter((g) => g.fields.length > 0);
  }

  /**
   * Inspects one form. With no argument, returns the form with the most fields.
   * `target` may be a form index or text matching the form's label/heading.
   */
  async inspectForm(target?: number | string): Promise<FormInfo> {
    const forms = await this.inspectForms();
    if (!forms.length) throw new ElementNotFoundError('No form fields found on the page');
    if (typeof target === 'number') {
      const f = forms.find((x) => x.index === target);
      if (!f) throw new ElementNotFoundError(`Form #${target} not found`, { details: { available: forms.map((x) => x.index) } });
      return f;
    }
    if (typeof target === 'string') {
      const scored = forms
        .map((f) => ({ f, s: Math.max(textMatchScore(target, f.label), textMatchScore(target, f.name), textMatchScore(target, f.id)) }))
        .sort((a, b) => b.s - a.s);
      const best = scored[0];
      if (!best || best.s < 0.5) throw new ElementNotFoundError(`No form matches "${target}"`, { details: { forms: forms.map((f) => f.label) } });
      if (scored[1] && best.s - scored[1].s < 0.04)
        throw new AmbiguousElementError(`Several forms match "${target}"`, { details: { forms: scored.slice(0, 4).map((x) => x.f.label) } });
      return best.f;
    }
    return [...forms].sort((a, b) => b.fields.length - a.fields.length)[0]!;
  }

  private buildForm(form: ScannedForm, els: ScannedElement[]): FormInfo {
    const fields: FormField[] = [];
    const radios = new Map<string, ScannedElement[]>();
    for (const el of els) {
      if (el.role === 'radio') {
        const key = el.nameAttr || el.container || 'radio';
        radios.set(key, [...(radios.get(key) ?? []), el]);
        continue;
      }
      if (!FIELD_ROLES.has(el.role) && !(el.tag === 'input' && el.type === 'file')) continue;
      fields.push({
        key: el.nameAttr || el.id || el.name,
        label: el.name || el.label || el.placeholder || el.nearbyText || el.nameAttr,
        kind: fieldKind(el),
        ref: el.ref,
        name: el.nameAttr,
        id: el.id,
        type: el.type,
        role: el.role,
        required: el.required,
        disabled: !el.enabled,
        readonly: el.readonly,
        visible: el.visible,
        value: el.type === 'password' ? (el.value ? '••••' : '') : el.value,
        checked: el.checked,
        placeholder: el.placeholder,
        autocomplete: el.autocomplete,
        description: el.description,
        options: el.options.map((o) => ({ value: o.value, label: o.label, selected: o.selected })),
      });
    }
    for (const [key, group] of radios) {
      const first = group[0]!;
      fields.push({
        key,
        label: first.container || first.nearbyText || key,
        kind: 'radio-group',
        ref: first.ref,
        name: first.nameAttr,
        id: '',
        type: 'radio',
        role: 'radiogroup',
        required: group.some((g) => g.required),
        disabled: group.every((g) => !g.enabled),
        readonly: false,
        visible: group.some((g) => g.visible),
        value: group.find((g) => g.checked)?.name ?? '',
        checked: null,
        placeholder: '',
        autocomplete: '',
        description: '',
        options: group.map((g) => ({ value: g.value, label: g.name, selected: g.checked === true, ref: g.ref })),
      });
    }
    fields.sort((a, b) => {
      const ea = els.findIndex((e) => e.ref === a.ref);
      const eb = els.findIndex((e) => e.ref === b.ref);
      return ea - eb;
    });
    const submitButtons = els
      .filter((e) => e.role === 'button' && (e.type === 'submit' || (e.tag === 'button' && (e.type === '' || e.type === 'submit')) || e.type === 'image'))
      .map((e) => {
        const cls = classifyAction(e.name, 'submit');
        return { ref: e.ref, name: e.name, consequential: true, categories: cls.categories };
      });
    return { index: form.index, label: form.label, name: form.name, id: form.id, action: redactUrl(form.action), method: form.method, fields, submitButtons };
  }

  /**
   * Maps structured data onto form fields, validates the whole mapping first, then fills fields in order.
   * Submission only happens when `submit` is set AND approval is granted.
   */
  async fillForm(data: Record<string, string | number | boolean | string[]>, options: FillFormOptions = {}): Promise<FillFormResult> {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ValidationError('fillForm data must be an object of { label: value }');
    const keys = Object.keys(data);
    if (!keys.length) throw new ValidationError('fillForm data is empty');
    const form = options.form !== undefined ? await this.inspectForm(options.form) : await this.pickForm(keys);
    const errors: string[] = [];
    const warnings: string[] = [];
    const mapping: FillFormResult['mapping'] = [];
    const used = new Map<string, string>();

    for (const key of keys) {
      const scored = form.fields
        .map((f) => ({
          f,
          s: Math.max(
            textMatchScore(key, f.label),
            textMatchScore(key, f.placeholder) * 0.92,
            textMatchScore(key, f.name.replace(/[_\-.]/g, ' ')) * 0.85,
            textMatchScore(key, f.id.replace(/[_\-.]/g, ' ')) * 0.8,
            f.key === key ? 1 : 0,
          ),
        }))
        .sort((a, b) => b.s - a.s);
      const best = scored[0];
      if (!best || best.s < 0.55) {
        errors.push(
          `"${key}": no matching field (closest: ${
            scored
              .slice(0, 3)
              .map((x) => `"${x.f.label}"`)
              .join(', ') || 'none'
          })`,
        );
        continue;
      }
      if (scored[1] && best.s - scored[1].s < 0.04 && scored[1].s >= 0.55) {
        errors.push(`"${key}": ambiguous between "${best.f.label}" and "${scored[1].f.label}"`);
        continue;
      }
      if (used.has(best.f.ref)) {
        errors.push(`"${key}" and "${used.get(best.f.ref)}" map to the same field "${best.f.label}"`);
        continue;
      }
      used.set(best.f.ref, key);
      const problem = validateFieldValue(best.f, data[key]!, this.host.services.config.security.uploads.allowedDirs);
      if (problem) errors.push(`"${key}" → "${best.f.label}": ${problem}`);
      if (best.f.disabled || best.f.readonly) errors.push(`"${key}" → "${best.f.label}": field is ${best.f.disabled ? 'disabled' : 'read-only'}`);
      mapping.push({ key, field: best.f.label, ref: best.f.ref, kind: best.f.kind, score: Math.round(best.s * 1000) / 1000 });
    }
    for (const f of form.fields) {
      if (f.required && !used.has(f.ref) && !f.value && f.kind !== 'checkbox') warnings.push(`required field "${f.label}" was not provided`);
    }
    if (errors.length) {
      throw new ValidationError(`Form mapping validation failed:\n  - ${errors.join('\n  - ')}`, {
        details: { errors, form: form.label, fields: form.fields.map((f) => f.label) },
      });
    }
    const result: FillFormResult = {
      form: { index: form.index, label: form.label },
      mapping,
      filled: [],
      warnings,
      submitted: false,
      dryRun: Boolean(options.dryRun),
    };
    if (options.dryRun) return result;

    const timeout = options.timeout ?? this.timeout;
    for (const m of mapping) {
      const field = form.fields.find((f) => f.ref === m.ref)!;
      const value = data[m.key]!;
      const ref: SmartElement = { ref: field.ref, name: field.label } as SmartElement;
      switch (field.kind) {
        case 'checkbox':
          await (toBool(value) ? this.check(ref, { timeout }) : this.uncheck(ref, { timeout }));
          break;
        case 'select':
        case 'multiselect':
          await this.select(ref, Array.isArray(value) ? value.map(String) : String(value), { timeout });
          break;
        case 'radio-group': {
          const opt = matchOption(
            field.options.map((o) => ({ ...o, disabled: false })),
            String(value),
          );
          const radioRef = field.options.find((o) => o.value === opt.value && o.label === opt.label)?.ref;
          if (!radioRef) throw new InteractionError(`Radio option "${String(value)}" not found`);
          await this.check({ ref: radioRef, name: opt.label } as SmartElement, { timeout });
          break;
        }
        case 'file':
          await this.uploadFile(ref, Array.isArray(value) ? value.map(String) : String(value), { timeout });
          break;
        default:
          await this.fill(ref, String(value), { timeout, sensitive: field.kind === 'password' });
      }
      result.filled.push(m.key);
    }

    if (options.submit) {
      let button: { ref: string; name: string } | undefined;
      if (options.submit === true) {
        if (form.submitButtons.length > 1)
          throw new AmbiguousElementError('Form has several submit buttons; pass submit: "<button text>"', {
            details: { buttons: form.submitButtons.map((b) => b.name) },
          });
        button = form.submitButtons[0];
      } else {
        const spec = parseTarget(options.submit);
        button = form.submitButtons
          .map((b) => ({ b, s: textMatchScore(spec.text, b.name) }))
          .sort((a, b) => b.s - a.s)
          .find((x) => x.s >= 0.6)?.b;
      }
      if (!button) throw new ElementNotFoundError('No submit button found for the form');
      const cls = classifyAction(button.name);
      const categories = [...new Set<ConsequentialCategory>(['form-submission', ...cls.categories])];
      await this.host.services.approvals.require({
        action: 'submit-form',
        target: button.name || form.label,
        url: redactUrl(this.host.adapter.url()),
        categories,
        reasons: [`submitting form "${form.label || form.index}"`, ...cls.reasons],
      });
      const snapshot = await this.scan();
      const el = snapshot.elements.find((e) => e.ref === button!.ref);
      if (!el) throw new ElementNotFoundError('Submit button disappeared before submission');
      await this.locatorFor(snapshot, el).click({ timeout });
      result.submitted = true;
    }
    return result;
  }

  private async pickForm(keys: string[]): Promise<FormInfo> {
    const forms = await this.inspectForms();
    if (!forms.length) throw new ElementNotFoundError('No form fields found on the page');
    if (forms.length === 1) return forms[0]!;
    const scored = forms
      .map((f) => ({
        f,
        s: keys.reduce(
          (acc, k) => acc + (Math.max(0, ...f.fields.map((x) => Math.max(textMatchScore(k, x.label), textMatchScore(k, x.name)))) >= 0.55 ? 1 : 0),
          0,
        ),
      }))
      .sort((a, b) => b.s - a.s);
    if (scored[1] && scored[0]!.s === scored[1].s) {
      throw new AmbiguousElementError('Several forms match the provided fields; pass { form: <index or label> }', {
        details: { forms: scored.map((x) => ({ index: x.f.index, label: x.f.label, matches: x.s })) },
      });
    }
    return scored[0]!.f;
  }
}

function toBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  return /^(true|yes|on|1|checked)$/i.test(String(v));
}

function matchOption<T extends { value: string; label: string; disabled?: boolean }>(options: T[], wanted: string): T {
  const w = normalizeText(wanted);
  const enabled = options.filter((o) => !o.disabled);
  const exact = enabled.find((o) => normalizeText(o.label) === w) ?? enabled.find((o) => normalizeText(o.value) === w);
  if (exact) return exact;
  const fuzzy = enabled.map((o) => ({ o, s: Math.max(textMatchScore(wanted, o.label), textMatchScore(wanted, o.value)) })).sort((a, b) => b.s - a.s);
  if (fuzzy[0] && fuzzy[0].s >= 0.8 && !(fuzzy[1] && fuzzy[0].s - fuzzy[1].s < 0.05)) return fuzzy[0].o;
  throw new ValidationError(`Option "${wanted}" not found`, { details: { available: enabled.slice(0, 50).map((o) => o.label) } });
}

function validateFieldValue(field: FormField, value: unknown, allowedDirs: string[]): string | null {
  const str = Array.isArray(value) ? value.join(',') : String(value);
  switch (field.kind) {
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str) ? null : 'not a valid email address';
    case 'number':
    case 'range':
      return str.trim() !== '' && Number.isFinite(Number(str)) ? null : 'not a number';
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(str) ? null : 'dates must use YYYY-MM-DD';
    case 'time':
      return /^\d{2}:\d{2}(:\d{2})?$/.test(str) ? null : 'times must use HH:MM';
    case 'datetime':
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(str) ? null : 'datetimes must use YYYY-MM-DDTHH:MM';
    case 'url':
      try {
        new URL(str);
        return null;
      } catch {
        return 'not a valid URL';
      }
    case 'checkbox':
      return typeof value === 'boolean' || /^(true|false|yes|no|on|off|1|0|checked|unchecked)$/i.test(str) ? null : 'checkbox values must be boolean';
    case 'select':
    case 'multiselect':
    case 'radio-group': {
      if (!field.options.length) return null; // custom combobox: options load dynamically
      const wanted = Array.isArray(value) ? value.map(String) : [str];
      if (field.kind !== 'multiselect' && wanted.length > 1) return 'only one option can be selected';
      for (const w of wanted) {
        try {
          matchOption(
            field.options.map((o) => ({ ...o, disabled: false })),
            w,
          );
        } catch {
          return `option "${w}" is not available (options: ${field.options
            .slice(0, 10)
            .map((o) => o.label)
            .join(', ')})`;
        }
      }
      return null;
    }
    case 'file': {
      const files = Array.isArray(value) ? value.map(String) : [str];
      try {
        for (const f of files) validateUploadPath(f, allowedDirs);
        return null;
      } catch (error) {
        return (error as Error).message;
      }
    }
    default:
      return typeof value === 'object' && !Array.isArray(value) ? 'value must be a string' : null;
  }
}
