import { normalizeText, queryCoverage, stringSimilarity, tokenOverlap, tokenize } from '@dream_engine/core';
import type { ScannedElement } from './dom-scan.js';

export type SmartAction = 'click' | 'fill' | 'select' | 'check' | 'hover' | 'any';

/** A structured target description. Strings are parsed into this form. */
export interface TargetSpec {
  /** Text describing the element (accessible name, label, placeholder, visible text...). */
  text: string;
  /** ARIA role hint, e.g. "button", "link", "textbox", "checkbox". */
  role?: string;
  /** Require exact (normalised) name/label match. */
  exact?: boolean;
  /** Restrict to elements inside a container whose landmark/legend/heading matches this text. */
  within?: string;
  /** Prefer elements spatially closest to visible text matching this string. */
  near?: string;
  /** Pick the n-th (0-based) candidate among equally ranked matches. Resolves ambiguity explicitly. */
  index?: number;
}

export type Target = string | TargetSpec;

const ROLE_WORDS: Record<string, string> = {
  button: 'button',
  btn: 'button',
  link: 'link',
  hyperlink: 'link',
  checkbox: 'checkbox',
  'check box': 'checkbox',
  toggle: 'switch',
  switch: 'switch',
  radio: 'radio',
  tab: 'tab',
  dropdown: 'combobox',
  'drop down': 'combobox',
  select: 'combobox',
  combobox: 'combobox',
  menu: 'menuitem',
  'menu item': 'menuitem',
  field: 'textbox',
  input: 'textbox',
  textbox: 'textbox',
  'text box': 'textbox',
  textarea: 'textbox',
  'search box': 'searchbox',
  searchbox: 'searchbox',
  heading: 'heading',
  header: 'heading',
  title: 'heading',
  image: 'img',
  picture: 'img',
  icon: 'img',
  slider: 'slider',
  option: 'option',
};

const ROLE_FAMILIES: Record<string, string[]> = {
  button: ['button', 'menuitem', 'tab', 'switch', 'link'],
  link: ['link', 'button', 'menuitem', 'tab'],
  textbox: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
  searchbox: ['searchbox', 'textbox', 'combobox'],
  combobox: ['combobox', 'listbox', 'textbox'],
  checkbox: ['checkbox', 'switch', 'menuitemcheckbox'],
  switch: ['switch', 'checkbox'],
  radio: ['radio', 'menuitemradio'],
  menuitem: ['menuitem', 'menuitemcheckbox', 'menuitemradio', 'button', 'link'],
  heading: ['heading'],
  img: ['img'],
  tab: ['tab', 'button', 'link'],
  slider: ['slider'],
  option: ['option', 'menuitem', 'treeitem'],
};

const ACTION_ROLES: Record<Exclude<SmartAction, 'any'>, Set<string>> = {
  click: new Set([
    'button',
    'link',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'tab',
    'checkbox',
    'radio',
    'switch',
    'option',
    'treeitem',
    'gridcell',
    'combobox',
    'img',
    'heading',
    'summary',
  ]),
  fill: new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']),
  select: new Set(['combobox', 'listbox', 'radiogroup']),
  check: new Set(['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio']),
  hover: new Set(['button', 'link', 'menuitem', 'tab', 'img', 'heading', 'option', 'treeitem']),
};

/** Parses a natural target description like "Sign in button" or "link: Pricing" into a TargetSpec. */
export function parseTarget(target: Target): TargetSpec {
  if (typeof target !== 'string') return { ...target, text: target.text.trim() };
  let text = target.trim();
  // Explicit "role: name" or "role=name" syntax.
  const explicit = /^(button|link|checkbox|radio|textbox|searchbox|combobox|heading|tab|menuitem|switch|img|option|slider)\s*[:=]\s*(.+)$/i.exec(text);
  if (explicit) return { role: (explicit[1] ?? '').toLowerCase(), text: (explicit[2] ?? '').trim().replace(/^["']|["']$/g, '') };
  // Quoted text with optional role word: 'the "Sign in" button'.
  const quoted = /["“']([^"”']+)["”']/.exec(text);
  let role: string | undefined;
  const lower = text.toLowerCase();
  for (const [word, r] of Object.entries(ROLE_WORDS).sort((a, b) => b[0].length - a[0].length)) {
    const re = new RegExp(`(^|\\s)(the\\s+)?${word.replace(' ', '\\s+')}$|^(the\\s+)?${word.replace(' ', '\\s+')}\\s+`, 'i');
    if (re.test(lower)) {
      const stripped = text.replace(re, ' ').trim();
      if (stripped) {
        role = r;
        text = stripped;
      }
      break;
    }
  }
  if (quoted) text = quoted[1] ?? text;
  text = text.replace(/^the\s+/i, '').trim();
  return role ? { text, role } : { text };
}

export interface MatchDetail {
  field: string;
  value: string;
  score: number;
}

export interface RankedCandidate {
  element: ScannedElement;
  score: number;
  match: MatchDetail | null;
  reasons: string[];
}

function splitIdentifier(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim();
}

/** Similarity between a query and a candidate value in [0,1]. */
export function textMatchScore(query: string, value: string, exact = false): number {
  const q = normalizeText(query);
  const v = normalizeText(value);
  if (!q || !v) return 0;
  if (q === v) return 1;
  if (exact) return 0;
  const qTokens = tokenize(q);
  const vTokens = tokenize(v);
  // Whole-phrase containment on word boundaries.
  const padded = ` ${v} `;
  if (padded.includes(` ${q} `)) {
    const extra = Math.max(0, vTokens.length - qTokens.length);
    return Math.max(0.6, 0.9 - extra * 0.05);
  }
  if (` ${q} `.includes(padded) && vTokens.length >= 1) {
    return Math.max(0.5, 0.8 - (qTokens.length - vTokens.length) * 0.08);
  }
  const coverage = queryCoverage(q, v);
  const overlap = tokenOverlap(q, v);
  const fuzzy = stringSimilarity(q, v);
  const tokenScore = coverage * 0.6 + overlap * 0.25;
  const fuzzyScore = fuzzy >= 0.75 ? fuzzy * 0.85 : 0;
  return Math.min(0.85, Math.max(tokenScore, fuzzyScore));
}

const FIELD_WEIGHTS: Array<[keyof ScannedElement, number]> = [
  ['name', 1],
  ['label', 1],
  ['ariaLabel', 1],
  ['text', 0.95],
  ['placeholder', 0.92],
  ['value', 0.85],
  ['title', 0.85],
  ['alt', 0.85],
  ['testId', 0.8],
  ['nameAttr', 0.75],
  ['id', 0.72],
  ['nearbyText', 0.7],
  ['description', 0.55],
];

function roleCompatible(role: string, hint: string): 'exact' | 'family' | 'none' {
  if (role === hint) return 'exact';
  if ((ROLE_FAMILIES[hint] ?? []).includes(role)) return 'family';
  return 'none';
}

export interface RankOptions {
  action?: SmartAction;
  /** Elements must reach this score to be considered (default 0.45). */
  minScore?: number;
  nearAnchors?: Array<{ x: number; y: number; width: number; height: number }>;
}

/**
 * Deterministically ranks scanned elements against a target. No AI involved:
 * text similarity across accessible fields × role compatibility × state penalties.
 */
export function rankCandidates(spec: TargetSpec, elements: ScannedElement[], options: RankOptions = {}): RankedCandidate[] {
  const action = options.action ?? 'any';
  const minScore = options.minScore ?? 0.45;
  const out: RankedCandidate[] = [];
  for (const el of elements) {
    if (spec.within) {
      const ctx = `${el.landmark} ${el.container}`;
      if (textMatchScore(spec.within, ctx) < 0.5 && !normalizeText(ctx).includes(normalizeText(spec.within))) continue;
    }
    let best: MatchDetail | null = null;
    for (const [field, weight] of FIELD_WEIGHTS) {
      const raw = el[field];
      if (typeof raw !== 'string' || !raw) continue;
      const value = field === 'nameAttr' || field === 'id' || field === 'testId' ? splitIdentifier(raw) : raw;
      const s = textMatchScore(spec.text, value, spec.exact) * weight;
      if (!best || s > best.score) best = { field, value: raw, score: s };
    }
    // Options inside a <select> also count for select actions ("Rwanda" in "Country").
    let score = best?.score ?? 0;
    const reasons: string[] = [];
    if (best && best.score > 0) reasons.push(`${best.field} "${best.value}" matches (${best.score.toFixed(2)})`);

    if (spec.role) {
      const compat = roleCompatible(el.role, spec.role);
      if (compat === 'exact') {
        score = Math.min(1, score + 0.05);
        reasons.push(`role ${el.role} matches hint`);
      } else if (compat === 'family') {
        score *= 0.9;
        reasons.push(`role ${el.role} is related to hint ${spec.role}`);
      } else {
        score *= 0.5;
        reasons.push(`role ${el.role || el.tag} does not match hint ${spec.role}`);
      }
    }
    if (action !== 'any') {
      const roles = ACTION_ROLES[action];
      const fits = roles.has(el.role) || (action === 'fill' && el.editable) || (action === 'click' && el.interactive);
      if (!fits) {
        score *= action === 'click' ? 0.6 : 0.3;
        reasons.push(`role ${el.role || el.tag} is unusual for ${action}`);
      }
      if (action === 'fill' && !el.editable) {
        score *= 0.5;
        reasons.push('element is not editable');
      }
    }
    if (!el.visible) {
      score *= 0.35;
      reasons.push('element is not visible');
    }
    if (!el.enabled) {
      score *= 0.85;
      reasons.push('element is disabled');
    }
    if (score < minScore) continue;
    out.push({ element: el, score: Math.round(score * 1000) / 1000, match: best, reasons });
  }

  if (spec.near && out.length) {
    applyNearPreference(spec.near, out, options.nearAnchors ?? []);
  }
  out.sort((a, b) => b.score - a.score || Number(b.element.visible) - Number(a.element.visible));
  return out;
}

export interface Resolution {
  status: 'resolved' | 'ambiguous' | 'not-found';
  candidate?: RankedCandidate;
  candidates: RankedCandidate[];
  reason: string;
}

/**
 * Chooses a single candidate or reports ambiguity. Never picks randomly: if the top candidates are
 * within `margin` of each other, the result is "ambiguous" unless `spec.index` selects one explicitly.
 */
export function resolveCandidates(spec: TargetSpec, ranked: RankedCandidate[], margin = 0.04): Resolution {
  if (!ranked.length) return { status: 'not-found', candidates: [], reason: `No element matches "${spec.text}"` };
  const top = ranked[0]!;
  const ties = ranked.filter((c) => top.score - c.score <= margin);
  if (spec.index !== undefined) {
    const chosen = ties[spec.index] ?? ranked[spec.index];
    if (!chosen) return { status: 'not-found', candidates: ranked, reason: `index ${spec.index} is out of range (${ranked.length} candidates)` };
    return { status: 'resolved', candidate: chosen, candidates: ranked, reason: `selected candidate #${spec.index} explicitly` };
  }
  if (ties.length > 1) {
    // Prefer a visible+enabled element when every other tie is hidden or disabled.
    const usable = ties.filter((c) => c.element.visible && c.element.enabled);
    if (usable.length === 1) return { status: 'resolved', candidate: usable[0]!, candidates: ranked, reason: 'only visible, enabled match among ties' };
    return {
      status: 'ambiguous',
      candidates: ranked,
      reason: `${ties.length} elements match "${spec.text}" equally well (score ${top.score}). Provide { within }, { near }, { role }, { exact } or { index } to disambiguate.`,
    };
  }
  return { status: 'resolved', candidate: top, candidates: ranked, reason: top.reasons.join('; ') };
}

/**
 * Re-ranks candidates by proximity to visible text (`{ near: "Report B" }`).
 * Primary signal: DOM tree distance (an element in the same list item, table row or card wins).
 * Secondary signal: pixel distance, which only separates candidates that are clearly farther away.
 * Implemented as penalties so a candidate that already scores 1.0 is not capped away.
 */
function applyNearPreference(near: string, out: RankedCandidate[], anchors: Array<{ x: number; y: number; width: number; height: number }>): void {
  const tree = out.map((c) => c.element.nearDistance ?? null);
  const known = tree.filter((d): d is number => d !== null);
  if (!known.length && !anchors.length) {
    for (const c of out) c.reasons.push(`text "${near}" was not found on the page`);
    return;
  }
  const minTree = known.length ? Math.min(...known) : 0;
  const maxTree = known.length ? Math.max(...known) : 0;
  const px = out.map((c) => {
    if (!anchors.length) return null;
    const cx = c.element.bbox.x + c.element.bbox.width / 2;
    const cy = c.element.bbox.y + c.element.bbox.height / 2;
    return Math.min(...anchors.map((a) => Math.hypot(cx - (a.x + a.width / 2), cy - (a.y + a.height / 2))));
  });
  const knownPx = px.filter((d): d is number => d !== null);
  const minPx = knownPx.length ? Math.min(...knownPx) : 0;
  out.forEach((c, i) => {
    let penalty = 0;
    const t = tree[i] ?? null;
    if (known.length) {
      const hops = t ?? maxTree + 2;
      penalty += Math.min(0.3, 0.1 * (hops - minTree));
      c.reasons.push(t === null ? `not in the same document region as "${near}"` : `${hops} DOM steps from "${near}"`);
    }
    const d = px[i];
    if (d !== null && d !== undefined) {
      penalty += Math.min(0.05, (0.05 * (d - minPx)) / Math.max(minPx, 50));
      c.reasons.push(`≈${Math.round(d)}px from "${near}"`);
    }
    c.score = Math.round(Math.max(0, c.score - penalty) * 1000) / 1000;
  });
}

/** Compact, serialisable summary of a candidate (used in diagnostics and errors). */
export function describeCandidate(c: RankedCandidate): Record<string, unknown> {
  return {
    ref: c.element.ref,
    role: c.element.role,
    name: c.element.name,
    tag: c.element.tag,
    score: c.score,
    visible: c.element.visible,
    enabled: c.element.enabled,
    landmark: c.element.landmark,
    container: c.element.container,
    selector: c.element.cssPath,
  };
}
