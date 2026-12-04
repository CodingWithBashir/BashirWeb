/**
 * Locator builders: `by.role('button', { name: 'Save' })` returns a selector string understood by
 * every BashirWeb method that takes a selector (`page.click`, `page.fill`, workflows, the remote API).
 *
 * The strings use Playwright's locator selector syntax (what `page.getByRole()` and friends compile
 * to), so they keep Playwright semantics: accessible names, label association, case-insensitive
 * substring matching unless `exact`, and so on. This module has no runtime dependency on Playwright,
 * so it is safe to use from the remote SDK.
 */

/** ARIA roles accepted by `by.role` (any string is passed through; these are the common ones). */
export type AriaRole =
  | 'alert'
  | 'alertdialog'
  | 'application'
  | 'article'
  | 'banner'
  | 'blockquote'
  | 'button'
  | 'caption'
  | 'cell'
  | 'checkbox'
  | 'code'
  | 'columnheader'
  | 'combobox'
  | 'complementary'
  | 'contentinfo'
  | 'definition'
  | 'deletion'
  | 'dialog'
  | 'directory'
  | 'document'
  | 'emphasis'
  | 'feed'
  | 'figure'
  | 'form'
  | 'generic'
  | 'grid'
  | 'gridcell'
  | 'group'
  | 'heading'
  | 'img'
  | 'insertion'
  | 'link'
  | 'list'
  | 'listbox'
  | 'listitem'
  | 'log'
  | 'main'
  | 'marquee'
  | 'math'
  | 'meter'
  | 'menu'
  | 'menubar'
  | 'menuitem'
  | 'menuitemcheckbox'
  | 'menuitemradio'
  | 'navigation'
  | 'none'
  | 'note'
  | 'option'
  | 'paragraph'
  | 'presentation'
  | 'progressbar'
  | 'radio'
  | 'radiogroup'
  | 'region'
  | 'row'
  | 'rowgroup'
  | 'rowheader'
  | 'scrollbar'
  | 'search'
  | 'searchbox'
  | 'separator'
  | 'slider'
  | 'spinbutton'
  | 'status'
  | 'strong'
  | 'subscript'
  | 'superscript'
  | 'switch'
  | 'tab'
  | 'table'
  | 'tablist'
  | 'tabpanel'
  | 'term'
  | 'textbox'
  | 'time'
  | 'timer'
  | 'toolbar'
  | 'tooltip'
  | 'tree'
  | 'treegrid'
  | 'treeitem';

export interface ByRoleOptions {
  /** Accessible name. Case-insensitive substring unless `exact`; a RegExp matches the whole name. */
  name?: string | RegExp;
  exact?: boolean;
  checked?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  includeHidden?: boolean;
  level?: number;
  pressed?: boolean | 'mixed';
  selected?: boolean;
}

export interface ByTextOptions {
  /** Whole-string, case-sensitive match (default: case-insensitive substring, whitespace-normalized). */
  exact?: boolean;
}

export interface FilterOptions {
  hasText?: string | RegExp;
  hasNotText?: string | RegExp;
  /** Keep elements containing a match for this selector (relative to the element). */
  has?: string;
  hasNot?: string;
  visible?: boolean;
}

/** Playwright's serialisation of a RegExp inside a selector (quotes and `>>` escaped). */
function regex(re: RegExp): string {
  if (re.unicode || (re as RegExp & { unicodeSets?: boolean }).unicodeSets) return String(re);
  return String(re)
    .replace(/(^|[^\\])(\\\\)*(["'`])/g, '$1$2\\$3')
    .replace(/>>/g, '\\>\\>');
}

function attr(value: string | RegExp, exact: boolean | undefined): string {
  if (value instanceof RegExp) return regex(value);
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"${exact ? 's' : 'i'}`;
}

function text(value: string | RegExp, exact: boolean | undefined): string {
  if (value instanceof RegExp) return regex(value);
  return `${JSON.stringify(value)}${exact ? 's' : 'i'}`;
}

function nonEmpty<T extends string | RegExp>(kind: string, value: T): T {
  if (value instanceof RegExp) return value;
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`by.${kind}() needs a non-empty string`);
  return value;
}

let testIdAttributeName = 'data-testid';

/**
 * Sets the attribute `by.testId()` and `getByTestId()` use by default (Playwright's
 * `selectors.setTestIdAttribute`). Also configurable as `browser.testIdAttribute`.
 */
export function setTestIdAttribute(attribute: string): void {
  if (typeof attribute !== 'string' || !/^[A-Za-z_][\w:.-]*$/.test(attribute)) throw new TypeError(`Invalid test id attribute "${attribute}"`);
  testIdAttributeName = attribute;
}

export function getTestIdAttribute(): string {
  return testIdAttributeName;
}

export const by = {
  /** Element by ARIA role and accessible name, e.g. `by.role('button', { name: 'Save' })`. */
  role(role: AriaRole | (string & {}), options: ByRoleOptions = {}): string {
    let s = `internal:role=${nonEmpty('role', role)}`;
    if (options.checked !== undefined) s += `[checked=${options.checked}]`;
    if (options.disabled !== undefined) s += `[disabled=${options.disabled}]`;
    if (options.selected !== undefined) s += `[selected=${options.selected}]`;
    if (options.expanded !== undefined) s += `[expanded=${options.expanded}]`;
    if (options.includeHidden !== undefined) s += `[include-hidden=${options.includeHidden}]`;
    if (options.level !== undefined) s += `[level=${options.level}]`;
    if (options.name !== undefined) s += `[name=${attr(options.name, options.exact)}]`;
    if (options.pressed !== undefined) s += `[pressed=${options.pressed}]`;
    return s;
  },
  /** Element containing the text. */
  text(value: string | RegExp, options: ByTextOptions = {}): string {
    return `internal:text=${text(nonEmpty('text', value), options.exact)}`;
  },
  /** Form control by its associated `<label>`, `aria-labelledby` or `aria-label`. */
  label(value: string | RegExp, options: ByTextOptions = {}): string {
    return `internal:label=${text(nonEmpty('label', value), options.exact)}`;
  },
  placeholder(value: string | RegExp, options: ByTextOptions = {}): string {
    return `internal:attr=[placeholder=${attr(nonEmpty('placeholder', value), options.exact)}]`;
  },
  altText(value: string | RegExp, options: ByTextOptions = {}): string {
    return `internal:attr=[alt=${attr(nonEmpty('altText', value), options.exact)}]`;
  },
  title(value: string | RegExp, options: ByTextOptions = {}): string {
    return `internal:attr=[title=${attr(nonEmpty('title', value), options.exact)}]`;
  },
  /** Exact match on a test id attribute (default `data-testid`); a RegExp matches the attribute value. */
  testId(id: string | RegExp, attribute: string = testIdAttributeName): string {
    if (!/^[A-Za-z_][\w:.-]*$/.test(attribute)) throw new TypeError(`Invalid test id attribute "${attribute}"`);
    return `internal:testid=[${attribute}=${attr(nonEmpty('testId', id), true)}]`;
  },
  /** Element by the `[ref=eN]` marker of an AI-mode aria snapshot (`page.ariaSnapshot({ mode: 'ai' })`). */
  ref(ref: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(ref)) throw new TypeError(`Invalid aria ref "${ref}"`);
    return `aria-ref=${ref}`;
  },
  /** `inner` resolved inside the elements matched by `outer`. */
  within(outer: string, inner: string): string {
    return `${outer} >> ${inner}`;
  },
  filter(selector: string, options: FilterOptions): string {
    let s = selector;
    if (options.hasText !== undefined) s += ` >> internal:has-text=${text(options.hasText, false)}`;
    if (options.hasNotText !== undefined) s += ` >> internal:has-not-text=${text(options.hasNotText, false)}`;
    if (options.has !== undefined) s += ` >> internal:has=${JSON.stringify(options.has)}`;
    if (options.hasNot !== undefined) s += ` >> internal:has-not=${JSON.stringify(options.hasNot)}`;
    if (options.visible !== undefined) s += ` >> visible=${options.visible}`;
    return s;
  },
  /** Elements matching either selector. */
  or(a: string, b: string): string {
    return `${a} >> internal:or=${JSON.stringify(b)}`;
  },
  /** Elements matching both selectors. */
  and(a: string, b: string): string {
    return `${a} >> internal:and=${JSON.stringify(b)}`;
  },
  nth(selector: string, index: number): string {
    if (!Number.isInteger(index)) throw new TypeError('by.nth() needs an integer index');
    return `${selector} >> nth=${index}`;
  },
  first(selector: string): string {
    return `${selector} >> nth=0`;
  },
  last(selector: string): string {
    return `${selector} >> nth=-1`;
  },
} as const;
