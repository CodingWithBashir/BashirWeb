/**
 * In-page scanning functions. These functions are serialised and executed inside the browser,
 * so they must be fully self-contained (no imports, no outer-scope references).
 */

export interface ScannedElement {
  ref: string;
  tag: string;
  role: string;
  name: string;
  text: string;
  label: string;
  placeholder: string;
  ariaLabel: string;
  title: string;
  alt: string;
  value: string;
  type: string;
  nameAttr: string;
  id: string;
  testId: string;
  href: string;
  visible: boolean;
  inViewport: boolean;
  enabled: boolean;
  editable: boolean;
  readonly: boolean;
  required: boolean;
  checked: boolean | null;
  multiple: boolean;
  options: Array<{ value: string; label: string; selected: boolean; disabled: boolean }>;
  bbox: { x: number; y: number; width: number; height: number };
  nearbyText: string;
  description: string;
  landmark: string;
  container: string;
  formIndex: number;
  cssPath: string;
  xpath: string;
  autocomplete: string;
  frameIndex: number;
  interactive: boolean;
  /** DOM tree distance (edges) to the closest text matching `near`; null when not requested or not found. */
  nearDistance: number | null;
}

export interface ScanArgs {
  scanId: string;
  includeHidden: boolean;
  includeNonInteractive: boolean;
  near: string | null;
  maxElements: number;
  /** When set, only elements matching this selector are scanned and existing refs are preserved. */
  only?: string | null;
}

export interface ScanResult {
  elements: ScannedElement[];
  nearAnchors: Array<{ x: number; y: number; width: number; height: number }>;
  viewport: { width: number; height: number; scrollX: number; scrollY: number; devicePixelRatio: number };
  documentSize: { width: number; height: number };
  url: string;
  title: string;
}

/** Scans the document for interactive (and optionally structural) elements. Runs in the browser. */
export function scanDocument(args: ScanArgs): ScanResult {
  const ATTR = 'data-bw-ref';
  if (!args.only) for (const old of Array.from(document.querySelectorAll(`[${ATTR}]`))) old.removeAttribute(ATTR);

  const clean = (s: string | null | undefined): string => (s ?? '').replace(/[\s\u00a0]+/g, ' ').trim();
  const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

  const INTERACTIVE_ROLES = new Set([
    'button',
    'link',
    'checkbox',
    'radio',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'option',
    'switch',
    'combobox',
    'textbox',
    'searchbox',
    'slider',
    'spinbutton',
    'listbox',
    'treeitem',
    'gridcell',
  ]);

  const implicitRole = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    switch (tag) {
      case 'a':
      case 'area':
        return el.hasAttribute('href') ? 'link' : '';
      case 'button':
        return 'button';
      case 'summary':
        return 'button';
      case 'select':
        return (el as HTMLSelectElement).multiple || (el as HTMLSelectElement).size > 1 ? 'listbox' : 'combobox';
      case 'textarea':
        return 'textbox';
      case 'option':
        return 'option';
      case 'img':
        return el.getAttribute('alt') === '' ? 'presentation' : 'img';
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        return 'heading';
      case 'nav':
        return 'navigation';
      case 'main':
        return 'main';
      case 'form':
        return 'form';
      case 'dialog':
        return 'dialog';
      case 'input':
        switch (type) {
          case 'checkbox':
            return 'checkbox';
          case 'radio':
            return 'radio';
          case 'range':
            return 'slider';
          case 'number':
            return 'spinbutton';
          case 'search':
            return 'searchbox';
          case 'button':
          case 'submit':
          case 'reset':
          case 'image':
            return 'button';
          case 'hidden':
            return '';
          case 'file':
            return 'button';
          case 'color':
          case 'date':
          case 'datetime-local':
          case 'month':
          case 'time':
          case 'week':
            return 'textbox';
          default:
            return el.hasAttribute('list') ? 'combobox' : 'textbox';
        }
      default:
        if ((el as HTMLElement).isContentEditable && el.getAttribute('contenteditable') !== null) return 'textbox';
        return '';
    }
  };

  const roleOf = (el: Element): string => {
    const explicit = clean(el.getAttribute('role')).split(' ')[0] ?? '';
    return explicit || implicitRole(el);
  };

  const isVisible = (el: Element): boolean => {
    const html = el as HTMLElement;
    if (typeof html.checkVisibility === 'function' && !html.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      // Hidden native checkboxes/radios with visible custom labels are common; treat them as visible if their label is.
      return false;
    }
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const textOf = (el: Element): string => {
    if (el instanceof HTMLElement) {
      const t = clean(el.innerText);
      if (t) return t;
    }
    let s = clean(el.textContent);
    if (!s) {
      const img = el.querySelector('img[alt], svg[aria-label], [aria-label]');
      if (img) s = clean(img.getAttribute('alt') ?? img.getAttribute('aria-label'));
    }
    return s;
  };

  const byIds = (ids: string): string =>
    clean(
      ids
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter((n): n is HTMLElement => Boolean(n))
        .map((n) => clean(n.innerText || n.textContent))
        .join(' '),
    );

  const labelFor = (el: Element): string => {
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length) {
      return clean(
        Array.from(labels)
          .map((l) => {
            const clone = l.cloneNode(true) as HTMLElement;
            for (const c of Array.from(clone.querySelectorAll('input, select, textarea, button'))) c.remove();
            return clean(clone.textContent);
          })
          .join(' '),
      );
    }
    return '';
  };

  const accessibleName = (el: Element, role: string): string => {
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const n = byIds(labelledby);
      if (n) return n;
    }
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (tag === 'input' && ['button', 'submit', 'reset'].includes(type)) {
        return clean((el as HTMLInputElement).value) || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '');
      }
      if (tag === 'input' && type === 'image') return clean(el.getAttribute('alt')) || 'Submit';
      const l = labelFor(el);
      if (l) return l;
      return clean(el.getAttribute('title')) || clean(el.getAttribute('placeholder'));
    }
    if (tag === 'img') return clean(el.getAttribute('alt')) || clean(el.getAttribute('title'));
    const nameFromContent = [
      'button',
      'link',
      'tab',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'option',
      'heading',
      'checkbox',
      'radio',
      'switch',
      'treeitem',
      'gridcell',
      'cell',
      'tooltip',
    ].includes(role);
    if (nameFromContent) {
      const t = textOf(el);
      if (t) return cut(t, 200);
    }
    return clean(el.getAttribute('title'));
  };

  const nearbyTextOf = (el: Element): string => {
    // Preceding sibling text or the closest ancestor's leading text (for unlabeled controls).
    let prev: Node | null = el.previousSibling;
    let hops = 0;
    while (prev && hops < 4) {
      const t = clean(prev.textContent);
      if (t) return cut(t, 80);
      prev = prev.previousSibling;
      hops++;
    }
    const parent = el.parentElement;
    if (parent) {
      const clone = parent.cloneNode(true) as HTMLElement;
      for (const c of Array.from(clone.querySelectorAll('input, select, textarea, button, script, style'))) c.remove();
      const t = clean(clone.textContent);
      if (t && t.length <= 120) return t;
    }
    return '';
  };

  const landmarkOf = (el: Element): string => {
    const lm = el.closest(
      'header, nav, main, footer, aside, form, dialog, [role="dialog"], [role="navigation"], [role="banner"], [role="main"], [role="contentinfo"], [role="search"], [role="complementary"], section[aria-label], section[aria-labelledby]',
    );
    if (!lm) return '';
    const role = roleOf(lm) || lm.tagName.toLowerCase();
    const name = clean(lm.getAttribute('aria-label')) || (lm.getAttribute('aria-labelledby') ? byIds(lm.getAttribute('aria-labelledby') ?? '') : '');
    return name ? `${role}:${name}` : role;
  };

  const containerOf = (el: Element): string => {
    const box = el.closest('fieldset, form, section, [role="group"], [role="region"], [role="dialog"], dialog, article, li, tr');
    if (!box) return '';
    const legend = box.querySelector(':scope > legend, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > caption');
    return cut(clean(legend?.textContent) || clean(box.getAttribute('aria-label')) || clean(box.getAttribute('name')) || clean(box.getAttribute('id')), 80);
  };

  const cssPath = (el: Element): string => {
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id) && document.querySelectorAll(`#${el.id}`).length === 1) return `#${el.id}`;
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node.nodeType === 1 && parts.length < 8) {
      let part = node.tagName.toLowerCase();
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) {
        parts.unshift(`#${node.id}`);
        break;
      }
      const parentEl: Element | null = node.parentElement;
      if (parentEl) {
        const same = Array.from(parentEl.children).filter((c) => c.tagName === node!.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parentEl;
    }
    return parts.join(' > ');
  };

  const xpathOf = (el: Element): string => {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node.nodeType === 1) {
      const parentEl: Element | null = node.parentElement;
      const tag = node.tagName.toLowerCase();
      if (!parentEl) {
        parts.unshift(tag);
        break;
      }
      const same = Array.from(parentEl.children).filter((c) => c.tagName === node!.tagName);
      parts.unshift(same.length > 1 ? `${tag}[${same.indexOf(node) + 1}]` : tag);
      node = parentEl;
    }
    return `/${parts.join('/')}`;
  };

  const forms = Array.from(document.forms);
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const interactiveSelector = [
    'a[href]',
    'area[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    'summary',
    'option',
    '[role]',
    '[contenteditable=""]',
    '[contenteditable="true"]',
    '[onclick]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  const structuralSelector = 'h1, h2, h3, h4, h5, h6, img[alt], label, p, li, td, th, legend, [aria-label]';

  const collect = (root: Document | ShadowRoot, into: Element[]): void => {
    const selector = args.includeNonInteractive ? `${interactiveSelector}, ${structuralSelector}` : interactiveSelector;
    for (const el of Array.from(root.querySelectorAll(selector))) into.push(el);
    for (const host of Array.from(root.querySelectorAll('*'))) {
      if (host.shadowRoot) collect(host.shadowRoot, into);
    }
  };
  const raw: Element[] = [];
  if (args.only) raw.push(...Array.from(document.querySelectorAll(args.only)));
  else collect(document, raw);

  // Text nodes matching `near`, used to rank candidates by DOM proximity (same row/card/list item first).
  const nearNodes: Text[] = [];
  if (args.near) {
    const needle = args.near.toLowerCase();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode()) && nearNodes.length < 20) {
      if (clean(node.textContent).toLowerCase().includes(needle) && node.parentElement && isVisible(node.parentElement)) nearNodes.push(node as Text);
    }
  }
  const treeDistance = (el: Element): number | null => {
    let best: number | null = null;
    for (const t of nearNodes) {
      if (el.contains(t)) return 0; // the anchor text is part of the element itself
      const ancestors = new Map<Node, number>();
      let hops = 0;
      for (let p: Node | null = el; p; p = p.parentNode) ancestors.set(p, hops++);
      hops = 0;
      for (let p: Node | null = t; p; p = p.parentNode, hops++) {
        const up = ancestors.get(p);
        if (up !== undefined) {
          const d = up + hops;
          if (best === null || d < best) best = d;
          break;
        }
      }
    }
    return best;
  };

  const elements: ScannedElement[] = [];
  const seen = new Set<Element>();
  let i = 0;
  for (const el of raw) {
    if (seen.has(el)) continue;
    seen.add(el);
    if (elements.length >= args.maxElements) break;
    const role = roleOf(el);
    const tag = el.tagName.toLowerCase();
    if (role === 'presentation' || role === 'none') continue;
    if (tag === 'option' && el.closest('select')) continue; // native options are reported on the select
    const interactive = INTERACTIVE_ROLES.has(role) || el.hasAttribute('onclick') || (el as HTMLElement).isContentEditable || tag === 'summary';
    if (!interactive && !args.includeNonInteractive && !args.only) continue;
    const visible = isVisible(el);
    if (!visible && !args.includeHidden && !args.only) {
      // Keep visually-hidden native checkboxes/radios whose label is visible (custom-styled controls).
      const lbl = (el as HTMLInputElement).labels?.[0];
      if (!(lbl && isVisible(lbl))) continue;
    }
    const r = el.getBoundingClientRect();
    const input = el as HTMLInputElement;
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    const disabled = (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true' || Boolean(el.closest('fieldset[disabled]'));
    const isTextControl =
      (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color'].includes(type)) ||
      tag === 'textarea' ||
      (el as HTMLElement).isContentEditable;
    const ro = input.readOnly === true || el.getAttribute('aria-readonly') === 'true';
    let checked: boolean | null = null;
    if (type === 'checkbox' || type === 'radio') checked = input.checked;
    else if (el.hasAttribute('aria-checked')) checked = el.getAttribute('aria-checked') === 'true';
    else if (el.hasAttribute('aria-pressed')) checked = el.getAttribute('aria-pressed') === 'true';
    const options: ScannedElement['options'] = [];
    if (tag === 'select') {
      for (const o of Array.from((el as HTMLSelectElement).options))
        options.push({ value: o.value, label: clean(o.label || o.text), selected: o.selected, disabled: o.disabled });
    } else if (tag === 'input' && el.hasAttribute('list')) {
      const list = document.getElementById(el.getAttribute('list') ?? '');
      if (list)
        for (const o of Array.from(list.querySelectorAll('option')))
          options.push({
            value: (o as HTMLOptionElement).value,
            label: clean((o as HTMLOptionElement).label || o.textContent),
            selected: false,
            disabled: false,
          });
    }
    const ref = (args.only && el.getAttribute(ATTR)) || `${args.scanId}-${i++}`;
    el.setAttribute(ATTR, ref);
    const form = (input.form as HTMLFormElement | null) ?? el.closest('form');
    const sensitive = type === 'password' || /cc-|card|cvv|cvc/i.test(el.getAttribute('autocomplete') ?? '');
    elements.push({
      ref,
      tag,
      role,
      name: accessibleName(el, role),
      text: tag === 'input' || tag === 'select' || tag === 'textarea' ? '' : cut(textOf(el), 200),
      label: tag === 'input' || tag === 'select' || tag === 'textarea' ? labelFor(el) : '',
      placeholder: clean(el.getAttribute('placeholder')),
      ariaLabel: clean(el.getAttribute('aria-label')),
      title: clean(el.getAttribute('title')),
      alt: clean(el.getAttribute('alt')),
      value: sensitive
        ? input.value
          ? '••••'
          : ''
        : tag === 'select'
          ? clean((el as HTMLSelectElement).selectedOptions[0]?.label ?? '')
          : isTextControl || ['button', 'submit', 'reset'].includes(type)
            ? cut(clean(input.value ?? ''), 200)
            : clean(input.value ?? ''),
      type: tag === 'input' ? type || 'text' : tag === 'textarea' ? 'textarea' : tag === 'select' ? (input.multiple ? 'select-multiple' : 'select-one') : type,
      nameAttr: el.getAttribute('name') ?? '',
      id: el.id ?? '',
      testId: el.getAttribute('data-testid') ?? el.getAttribute('data-test') ?? el.getAttribute('data-qa') ?? '',
      href: tag === 'a' ? (el as HTMLAnchorElement).href : '',
      visible,
      inViewport: visible && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw,
      enabled: !disabled,
      editable: !disabled && !ro && (isTextControl || role === 'textbox' || role === 'searchbox' || (role === 'combobox' && tag === 'input')),
      readonly: ro,
      required: input.required === true || el.getAttribute('aria-required') === 'true',
      checked,
      multiple: input.multiple === true || el.getAttribute('aria-multiselectable') === 'true',
      options,
      bbox: { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height },
      nearbyText: tag === 'input' || tag === 'select' || tag === 'textarea' || role === 'combobox' || role === 'textbox' ? nearbyTextOf(el) : '',
      description: el.getAttribute('aria-describedby') ? cut(byIds(el.getAttribute('aria-describedby') ?? ''), 200) : '',
      landmark: landmarkOf(el),
      container: containerOf(el),
      formIndex: form ? forms.indexOf(form as HTMLFormElement) : -1,
      cssPath: cssPath(el),
      xpath: xpathOf(el),
      autocomplete: el.getAttribute('autocomplete') ?? '',
      frameIndex: 0,
      interactive,
      nearDistance: nearNodes.length ? treeDistance(el) : null,
    });
  }

  const nearAnchors: ScanResult['nearAnchors'] = [];
  for (const node of nearNodes) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    nearAnchors.push({ x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height });
  }

  return {
    elements,
    nearAnchors,
    viewport: { width: vw, height: vh, scrollX: window.scrollX, scrollY: window.scrollY, devicePixelRatio: window.devicePixelRatio },
    documentSize: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
    url: location.href,
    title: document.title,
  };
}

export interface ScannedForm {
  index: number;
  name: string;
  id: string;
  action: string;
  method: string;
  /** Text of the form heading / legend / aria-label. */
  label: string;
}

/** Lists the forms in the document (runs in the browser). */
export function scanForms(): ScannedForm[] {
  const clean = (s: string | null | undefined): string => (s ?? '').replace(/[\s\u00a0]+/g, ' ').trim();
  return Array.from(document.forms).map((f, index) => {
    const prev = f.previousElementSibling;
    const prevHeading = prev && prev.matches('h1, h2, h3, h4') ? clean(prev.textContent) : '';
    const labelledby = f.getAttribute('aria-labelledby');
    const lb = labelledby ? clean(document.getElementById(labelledby)?.textContent) : '';
    return {
      index,
      name: f.getAttribute('name') ?? '',
      id: f.id,
      action: f.action,
      method: (f.getAttribute('method') ?? 'get').toLowerCase(),
      label: clean(f.getAttribute('aria-label')) || lb || clean(f.querySelector('legend, h1, h2, h3, h4')?.textContent) || prevHeading,
    };
  });
}

/** Captures a fingerprint of the element with the given ref (runs in the browser). */
export function readRefState(ref: string): { attached: boolean; connected: boolean } {
  const el = document.querySelector(`[data-bw-ref="${CSS.escape(ref)}"]`);
  return { attached: Boolean(el), connected: Boolean(el?.isConnected) };
}
