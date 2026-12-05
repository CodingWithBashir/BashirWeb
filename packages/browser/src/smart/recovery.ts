import { normalizeText, stringSimilarity } from '@dream_engine/core';
import type { KeyValueStore } from '@dream_engine/storage';
import type { ScannedElement } from './dom-scan.js';

/** Identity of an element captured at interaction time, used to re-find it later. */
export interface ElementFingerprint {
  role: string;
  name: string;
  tag: string;
  type: string;
  text: string;
  label: string;
  placeholder: string;
  nameAttr: string;
  id: string;
  testId: string;
  href: string;
  landmark: string;
  container: string;
  bbox: { x: number; y: number; width: number; height: number };
  capturedAt: string;
  url: string;
}

export function fingerprintOf(el: ScannedElement, url: string): ElementFingerprint {
  return {
    role: el.role,
    name: el.name,
    tag: el.tag,
    type: el.type,
    text: el.text,
    label: el.label,
    placeholder: el.placeholder,
    nameAttr: el.nameAttr,
    id: el.id,
    testId: el.testId,
    href: el.href,
    landmark: el.landmark,
    container: el.container,
    bbox: el.bbox,
    capturedAt: new Date().toISOString(),
    url,
  };
}

function eq(a: string, b: string): number | null {
  if (!a && !b) return null;
  if (!a || !b) return 0;
  return a === b ? 1 : 0;
}

function sim(a: string, b: string): number | null {
  if (!a && !b) return null;
  if (!a || !b) return 0;
  return normalizeText(a) === normalizeText(b) ? 1 : stringSimilarity(a, b);
}

function hrefPath(href: string): string {
  try {
    const u = new URL(href);
    return `${u.pathname}${u.search}`;
  } catch {
    return href;
  }
}

/**
 * Similarity between a stored fingerprint and a candidate element, in [0,1].
 * Weighted over the identity signals that are present on either side.
 */
export function fingerprintSimilarity(fp: ElementFingerprint, el: ScannedElement): { score: number; signals: Record<string, number> } {
  const parts: Array<[string, number | null, number]> = [
    ['role', eq(fp.role, el.role), 0.2],
    ['name', sim(fp.name, el.name), 0.3],
    ['tag', eq(fp.tag, el.tag), 0.06],
    ['type', eq(fp.type, el.type), 0.06],
    ['label', sim(fp.label, el.label), 0.08],
    ['placeholder', sim(fp.placeholder, el.placeholder), 0.06],
    ['nameAttr', eq(fp.nameAttr, el.nameAttr), 0.06],
    ['testId', eq(fp.testId, el.testId), 0.1],
    ['id', eq(fp.id, el.id), 0.04],
    ['href', fp.href || el.href ? eq(hrefPath(fp.href), hrefPath(el.href)) : null, 0.06],
    ['landmark', eq(fp.landmark, el.landmark), 0.04],
    ['container', sim(fp.container, el.container), 0.04],
  ];
  let total = 0;
  let weight = 0;
  const signals: Record<string, number> = {};
  for (const [name, value, w] of parts) {
    if (value === null) continue;
    // A changed id is expected during recovery; it should not dominate.
    signals[name] = Math.round(value * 100) / 100;
    total += value * w;
    weight += w;
  }
  // Positional proximity as a weak tie-breaker.
  const dx = fp.bbox.x + fp.bbox.width / 2 - (el.bbox.x + el.bbox.width / 2);
  const dy = fp.bbox.y + fp.bbox.height / 2 - (el.bbox.y + el.bbox.height / 2);
  const pos = Math.max(0, 1 - Math.hypot(dx, dy) / 600);
  signals.position = Math.round(pos * 100) / 100;
  total += pos * 0.04;
  weight += 0.04;
  return { score: weight ? Math.round((total / weight) * 1000) / 1000 : 0, signals };
}

export interface RecoveryRecord {
  time: string;
  target: string;
  action: string;
  url: string;
  accepted: boolean;
  confidence: number;
  runnerUpConfidence: number;
  strategy: 'fingerprint';
  reason: string;
  original: Pick<ElementFingerprint, 'role' | 'name' | 'tag' | 'id'>;
  recovered: { role: string; name: string; tag: string; id: string; selector: string } | null;
  signals?: Record<string, number>;
}

export interface RecoveryDecision {
  accepted: boolean;
  element: ScannedElement | null;
  confidence: number;
  reason: string;
  record: RecoveryRecord;
}

export interface RecoveryOptions {
  minConfidence: number;
  consequentialMinConfidence: number;
  /** Required gap between the best and second-best candidate. */
  minMargin?: number;
}

/**
 * Controlled locator recovery. It compares candidates against the original fingerprint and only accepts
 * a replacement when confidence is high and unambiguous; consequential actions require a stricter threshold.
 */
export class RecoveryEngine {
  readonly history: RecoveryRecord[] = [];
  private cancelled = false;

  constructor(private readonly options: RecoveryOptions) {}

  /** Cancels all future recoveries (e.g. while debugging a flaky page). */
  cancel(): void {
    this.cancelled = true;
  }
  resume(): void {
    this.cancelled = false;
  }
  get isCancelled(): boolean {
    return this.cancelled;
  }

  decide(input: {
    target: string;
    action: string;
    url: string;
    fingerprint: ElementFingerprint;
    candidates: ScannedElement[];
    consequential: boolean;
  }): RecoveryDecision {
    const threshold = input.consequential ? this.options.consequentialMinConfidence : this.options.minConfidence;
    const minMargin = this.options.minMargin ?? 0.08;
    const scored = input.candidates
      .filter((c) => c.visible && c.enabled)
      .map((c) => ({ c, ...fingerprintSimilarity(input.fingerprint, c) }))
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    const second = scored[1];
    let accepted = false;
    let reason: string;
    if (this.cancelled) reason = 'recovery is cancelled';
    else if (!best) reason = 'no visible, enabled candidates';
    else if (best.score < threshold)
      reason = `best candidate confidence ${best.score} is below threshold ${threshold}${input.consequential ? ' (consequential action)' : ''}`;
    else if (second && best.score - second.score < minMargin)
      reason = `ambiguous: runner-up confidence ${second.score} is within ${minMargin} of ${best.score}`;
    else {
      accepted = true;
      reason = `matched original element with confidence ${best.score}`;
    }
    const record: RecoveryRecord = {
      time: new Date().toISOString(),
      target: input.target,
      action: input.action,
      url: input.url,
      accepted,
      confidence: best?.score ?? 0,
      runnerUpConfidence: second?.score ?? 0,
      strategy: 'fingerprint',
      reason,
      original: { role: input.fingerprint.role, name: input.fingerprint.name, tag: input.fingerprint.tag, id: input.fingerprint.id },
      recovered: best ? { role: best.c.role, name: best.c.name, tag: best.c.tag, id: best.c.id, selector: best.c.cssPath } : null,
      ...(best ? { signals: best.signals } : {}),
    };
    this.history.push(record);
    if (this.history.length > 500) this.history.shift();
    return { accepted, element: accepted && best ? best.c : null, confidence: best?.score ?? 0, reason, record };
  }
}

/**
 * Remembers element fingerprints per page and selector so that a selector that stops matching
 * (e.g. after an id change) can be recovered by identity. Optionally persisted in SQLite.
 */
export class LocatorMemory {
  private readonly memory = new Map<string, ElementFingerprint>();

  constructor(private readonly store?: KeyValueStore) {}

  static key(url: string, selector: string): string {
    try {
      const u = new URL(url);
      return `${u.origin}${u.pathname}::${selector}`;
    } catch {
      return `${url}::${selector}`;
    }
  }

  remember(url: string, selector: string, fp: ElementFingerprint): void {
    const key = LocatorMemory.key(url, selector);
    this.memory.set(key, fp);
    this.store?.set(`locator:${key}`, fp, 30 * 24 * 3600_000);
  }

  recall(url: string, selector: string): ElementFingerprint | undefined {
    const key = LocatorMemory.key(url, selector);
    return this.memory.get(key) ?? this.store?.get<ElementFingerprint>(`locator:${key}`);
  }

  /** Looks up a fingerprint for the selector on any path of the same origin (pages often move). */
  recallAnyPath(url: string, selector: string): ElementFingerprint | undefined {
    const direct = this.recall(url, selector);
    if (direct) return direct;
    let origin = '';
    try {
      origin = new URL(url).origin;
    } catch {
      return undefined;
    }
    for (const [key, fp] of this.memory) if (key.startsWith(origin) && key.endsWith(`::${selector}`)) return fp;
    return undefined;
  }

  get size(): number {
    return this.memory.size;
  }
}
