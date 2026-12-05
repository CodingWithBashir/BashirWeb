import { describe, expect, it } from 'vitest';
import { validateJsonSchema } from '@dream_engine/agent';
import { by, urlMatches } from '@dream_engine/browser';
import { scriptSource } from '../../packages/browser/src/context.ts';

describe('by selector builder', () => {
  // Expected strings are Playwright's own (page.getByRole(...) etc.); verified against playwright-core 1.65.
  it.each([
    [by.role('button', { name: 'Save' }), 'internal:role=button[name="Save"i]'],
    [by.role('button', { name: 'Save', exact: true }), 'internal:role=button[name="Save"s]'],
    [by.role('heading', { level: 2 }), 'internal:role=heading[level=2]'],
    [by.role('checkbox', { checked: true, disabled: false }), 'internal:role=checkbox[checked=true][disabled=false]'],
    [by.role('link', { name: /docs?/i }), 'internal:role=link[name=/docs?/i]'],
    [by.text('Hello "world"'), 'internal:text="Hello \\"world\\""i'],
    [by.text('Exact', { exact: true }), 'internal:text="Exact"s'],
    [by.text(/^Total: \d+$/), 'internal:text=/^Total: \\d+$/'],
    [by.label('Email address'), 'internal:label="Email address"i'],
    [by.placeholder('Search'), 'internal:attr=[placeholder="Search"i]'],
    [by.altText('Logo', { exact: true }), 'internal:attr=[alt="Logo"s]'],
    [by.title('Close'), 'internal:attr=[title="Close"i]'],
    [by.testId('submit'), 'internal:testid=[data-testid="submit"s]'],
    [by.testId('submit', 'data-qa'), 'internal:testid=[data-qa="submit"s]'],
    [by.ref('e12'), 'aria-ref=e12'],
    [by.within('#nav', by.role('link')), '#nav >> internal:role=link'],
    [by.filter('li', { hasText: 'Beta' }), 'li >> internal:has-text="Beta"i'],
    [by.filter('li', { has: 'button' }), 'li >> internal:has="button"'],
    [by.filter('li', { visible: true }), 'li >> visible=true'],
    [by.or('button', 'a'), 'button >> internal:or="a"'],
    [by.and('button', '.primary'), 'button >> internal:and=".primary"'],
    [by.nth('li', 2), 'li >> nth=2'],
    [by.first('li'), 'li >> nth=0'],
    [by.last('li'), 'li >> nth=-1'],
  ])('%s', (actual, expected) => {
    expect(actual).toBe(expected);
  });

  it('rejects malformed input', () => {
    expect(() => by.text('')).toThrow(TypeError);
    expect(() => by.ref('e1 >> css=body')).toThrow(TypeError);
    expect(() => by.testId('x', 'bad attr')).toThrow(TypeError);
    expect(() => by.nth('li', 1.5)).toThrow(TypeError);
  });
});

describe('urlMatches', () => {
  it('supports globs, exact strings, RegExps and predicates', () => {
    const u = 'https://example.com/api/v1/items?id=3';
    expect(urlMatches('**/api/**', u)).toBe(true);
    expect(urlMatches('https://example.com/api/*', 'https://example.com/api/items')).toBe(true);
    expect(urlMatches(u, u)).toBe(true);
    expect(urlMatches('https://example.com/api', u)).toBe(false); // no `*`: whole-URL match
    expect(urlMatches(/items\?id=\d+$/, u)).toBe(true);
    const g = /items/g;
    expect(urlMatches(g, u) && urlMatches(g, u)).toBe(true); // global RegExps are not stateful here
    expect(urlMatches((x) => x.endsWith('=3'), u)).toBe(true);
  });
});

describe('agent schema pattern keyword', () => {
  it('validates string patterns', () => {
    const schema = { type: 'string' as const, pattern: '^(?:f[0-9]+)?e[0-9]+$' };
    expect(validateJsonSchema(schema, 'e12')).toEqual([]);
    expect(validateJsonSchema(schema, 'f1e3')).toEqual([]);
    expect(validateJsonSchema(schema, 'e1 >> css=body')).toHaveLength(1);
  });
});

describe('init script serialisation', () => {
  it('passes strings through and wraps functions with a JSON argument', () => {
    expect(scriptSource('window.a = 1')).toBe('window.a = 1');
    const src = scriptSource((arg: { n: number }) => arg.n, { n: 2 });
    expect(src).toMatch(/^\(.*\)\(\{"n":2\}\);$/s);
    expect(new Function(`return ${src.slice(0, -1)}`)()).toBe(2);
    expect(() => scriptSource(42 as never)).toThrow();
  });
});
