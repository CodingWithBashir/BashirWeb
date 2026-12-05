import { ValidationError, isPlainObject } from '@dream_engine/core';
import type { BashirPage, Target } from '@dream_engine/browser';

type Args = Record<string, unknown>;

function s(args: Args, key: string, required = true): string {
  const v = args[key];
  if (typeof v === 'string' && v.length > 0) return v;
  if (!required && v === undefined) return '';
  throw new ValidationError(`"${key}" must be a non-empty string`);
}

function target(args: Args): Target {
  const t = args['target'];
  if (typeof t === 'string' && t.trim()) return t;
  if (isPlainObject(t) && typeof t['text'] === 'string') return t as unknown as Target;
  throw new ValidationError('"target" must be a string or { text, role?, exact?, within?, near?, index? }');
}

function opts(args: Args): Args {
  const o = args['options'];
  if (o === undefined) return {};
  if (!isPlainObject(o)) throw new ValidationError('"options" must be an object');
  return o;
}

/**
 * Options for actions that can trigger consequential effects. Remote callers cannot opt out of the
 * approval gate: the element (or focused element, for keyboard activation) is always classified.
 */
function guarded(args: Args): Args {
  return { ...opts(args), guardConsequential: true };
}

function query(args: Args): { index?: number } {
  const i = args['index'];
  if (i === undefined) return {};
  if (typeof i !== 'number' || !Number.isInteger(i) || i < 0) throw new ValidationError('"index" must be a non-negative integer');
  return { index: i };
}

function values(args: Args): string | string[] {
  const v = args['value'] ?? args['values'];
  if (typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))) return v as string | string[];
  throw new ValidationError('"value" must be a string or string[]');
}

/**
 * Remote-callable page actions. This table is the contract between the hosted server and `RemotePage`;
 * every action maps to a real BashirPage method.
 */
export const PAGE_ACTIONS: Record<string, (page: BashirPage, args: Args) => Promise<unknown>> = {
  goto: (p, a) => p.goto(s(a, 'url'), opts(a)),
  reload: (p, a) => p.reload(opts(a)),
  back: (p, a) => p.back(opts(a)),
  forward: (p, a) => p.forward(opts(a)),
  url: async (p) => p.url(),
  title: (p) => p.title(),
  content: (p) => p.content(),
  click: (p, a) => p.click(s(a, 'selector'), guarded(a)),
  doubleClick: (p, a) => p.doubleClick(s(a, 'selector'), guarded(a)),
  hover: (p, a) => p.hover(s(a, 'selector'), opts(a)),
  focus: (p, a) => p.focus(s(a, 'selector'), opts(a)),
  fill: (p, a) => p.fill(s(a, 'selector'), typeof a['value'] === 'string' ? a['value'] : s(a, 'value'), opts(a)),
  type: (p, a) => p.type(s(a, 'selector'), typeof a['text'] === 'string' ? a['text'] : s(a, 'text'), opts(a)),
  select: (p, a) => p.select(s(a, 'selector'), values(a), opts(a)),
  check: (p, a) => p.check(s(a, 'selector'), guarded(a)),
  uncheck: (p, a) => p.uncheck(s(a, 'selector'), guarded(a)),
  press: (p, a) => p.press(s(a, 'key'), { ...guarded(a), ...(typeof a['selector'] === 'string' ? { selector: a['selector'] } : {}) }),
  scroll: (p, a) => p.scroll(opts(a)),
  waitFor: (p, a) => p.waitFor(opts(a)),
  extract: (p, a) => p.extract(opts(a) as never),
  inspect: (p, a) => p.inspect(opts(a)),
  consoleMessages: async (p, a) => p.consoleMessages(typeof a['limit'] === 'number' ? a['limit'] : 100),
  screenshot: async (p, a) => {
    const { path: _ignored, ...o } = opts(a);
    const shot = await p.screenshot(o);
    const { buffer, ...meta } = shot;
    return { ...meta, data: buffer.toString('base64') };
  },
  pdf: async (p, a) => {
    // Paths refer to the server's filesystem: never honoured remotely; the PDF is returned inline.
    const { path: _ignored, ...o } = opts(a);
    const r = await p.pdf(o);
    return { bytes: r.bytes, url: r.url, data: r.buffer.toString('base64') };
  },
  ariaSnapshot: (p, a) => p.ariaSnapshot(opts(a)),
  count: (p, a) => p.count(s(a, 'selector')),
  isVisible: (p, a) => p.isVisible(s(a, 'selector'), query(a)),
  isHidden: (p, a) => p.isHidden(s(a, 'selector'), query(a)),
  isEnabled: (p, a) => p.isEnabled(s(a, 'selector'), query(a)),
  isDisabled: (p, a) => p.isDisabled(s(a, 'selector'), query(a)),
  isEditable: (p, a) => p.isEditable(s(a, 'selector'), query(a)),
  isChecked: (p, a) => p.isChecked(s(a, 'selector'), query(a)),
  inputValue: (p, a) => p.inputValue(s(a, 'selector'), query(a)),
  innerText: (p, a) => p.innerText(s(a, 'selector'), query(a)),
  innerHTML: (p, a) => p.innerHTML(s(a, 'selector'), query(a)),
  getAttribute: (p, a) => p.getAttribute(s(a, 'selector'), s(a, 'name'), query(a)),
  allTextContents: (p, a) => p.allTextContents(s(a, 'selector')),
  clear: (p, a) => p.clear(s(a, 'selector'), opts(a)),
  setChecked: (p, a) => {
    if (typeof a['checked'] !== 'boolean') throw new ValidationError('"checked" must be a boolean');
    return p.setChecked(s(a, 'selector'), a['checked'], guarded(a));
  },
  emulateMedia: (p, a) => p.emulateMedia(opts(a)),
  setViewport: (p, a) => {
    const w = a['width'];
    const h = a['height'];
    if (typeof w !== 'number' || typeof h !== 'number') throw new ValidationError('"width" and "height" must be numbers');
    return p.setViewport({ width: w, height: h });
  },
  'smart.find': (p, a) => p.smart.find(target(a), opts(a)),
  'smart.findAll': (p, a) => p.smart.findAll(target(a), opts(a)),
  'smart.diagnose': (p, a) => p.smart.diagnose(target(a)),
  'smart.click': (p, a) => p.smart.click(target(a), opts(a)),
  'smart.hover': (p, a) => p.smart.hover(target(a), opts(a)),
  'smart.fill': (p, a) => p.smart.fill(target(a), typeof a['value'] === 'string' ? a['value'] : s(a, 'value'), opts(a)),
  'smart.type': (p, a) => p.smart.type(target(a), typeof a['text'] === 'string' ? a['text'] : s(a, 'text'), opts(a)),
  'smart.press': (p, a) => p.smart.press(target(a), s(a, 'key'), opts(a)),
  'smart.select': (p, a) => p.smart.select(target(a), values(a), opts(a)),
  'smart.check': (p, a) => p.smart.check(target(a), opts(a)),
  'smart.uncheck': (p, a) => p.smart.uncheck(target(a), opts(a)),
  'smart.inspect': (p, a) => p.smart.inspect(opts(a)),
  'smart.inspectForms': (p) => p.smart.inspectForms(),
  'smart.inspectForm': (p, a) => p.smart.inspectForm(typeof a['form'] === 'number' || typeof a['form'] === 'string' ? a['form'] : undefined),
  'smart.fillForm': (p, a) => {
    if (!isPlainObject(a['data'])) throw new ValidationError('"data" must be an object');
    return p.smart.fillForm(a['data'] as Record<string, string>, opts(a));
  },
  'visual.inspectLayout': (p) => p.visual.inspectLayout(),
  'visual.getVisibleElements': (p, a) => p.visual.getVisibleElements(opts(a)),
  'visual.getBoundingBox': (p, a) => p.visual.getBoundingBox(s(a, 'selector')),
  'network.summary': async (p) => p.network.summary(),
  'network.list': async (p, a) => p.network.list(opts(a)),
  'network.webSockets': async (p) => p.network.webSockets(),
};

export const PAGE_ACTION_NAMES = Object.keys(PAGE_ACTIONS);

export async function runPageAction(page: BashirPage, action: string, args: Args): Promise<unknown> {
  const fn = PAGE_ACTIONS[action];
  if (!fn) throw new ValidationError(`Unknown page action "${action}". Available: ${PAGE_ACTION_NAMES.join(', ')}`);
  return fn(page, args);
}
