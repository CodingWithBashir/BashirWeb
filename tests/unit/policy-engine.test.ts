import { describe, expect, it } from 'vitest';
import { SecurityPolicyEngine, hintFromAttributes, CONSEQUENTIAL_HINT_ATTRIBUTE, DEFAULT_LOCALIZATIONS, type SiteRule } from '@dream_engine/security';

describe('hintFromAttributes (data-bw-consequential)', () => {
  it('detects the explicit hint attribute', () => {
    expect(hintFromAttributes([['data-bw-consequential', '']])).toBe(true);
    expect(hintFromAttributes([['data-bw-consequential', 'delete']])).toBe(true);
  });
  it('returns false when the hint is absent', () => {
    expect(
      hintFromAttributes([
        ['aria-label', 'Delete'],
        ['title', 'remove'],
      ]),
    ).toBe(false);
    expect(hintFromAttributes([])).toBe(false);
  });
  it('exports the hint attribute name', () => {
    expect(CONSEQUENTIAL_HINT_ATTRIBUTE).toBe('data-bw-consequential');
  });
});

describe('SecurityPolicyEngine — default keywords', () => {
  const engine = new SecurityPolicyEngine();
  it('classifies English consequential keywords (default behaviour preserved)', () => {
    const cls = engine.classify(['Delete my account']);
    expect(cls.consequential).toBe(true);
    expect(cls.categories).toContain('account-deletion');
  });
  it('does not flag harmless text', () => {
    const cls = engine.classify(['Learn more', 'About us']);
    expect(cls.consequential).toBe(false);
  });
});

describe('SecurityPolicyEngine — explicit hint (highest priority)', () => {
  const engine = new SecurityPolicyEngine();
  it('marks an element consequential when the hint is present, even with harmless text', () => {
    const cls = engine.classify(['Save'], { hint: true });
    expect(cls.consequential).toBe(true);
    expect(cls.reasons.some((r) => r.includes('hint'))).toBe(true);
  });
  it('does not mark when the hint is absent', () => {
    const cls = engine.classify(['Save'], { hint: false });
    expect(cls.consequential).toBe(false);
  });
});

describe('SecurityPolicyEngine — per-site declarative rules', () => {
  const sites: SiteRule[] = [
    { match: 'shop.example.com', categories: ['purchase'] },
    { match: 'admin.example.com', note: 'admin console', patterns: [{ category: 'destructive', patterns: [/\bpurge\b/i] }] },
  ];
  const engine = new SecurityPolicyEngine({ sites });

  it('matches a site by domain and applies its categories', () => {
    const cls = engine.classify(['Continue'], { url: 'https://shop.example.com/cart' });
    expect(cls.consequential).toBe(true);
    expect(cls.categories).toContain('purchase');
    expect(cls.reasons.some((r) => r.includes('shop.example.com'))).toBe(true);
  });
  it('matches subdomains of a bare domain', () => {
    const cls = engine.classify(['Continue'], { url: 'https://www.shop.example.com/' });
    expect(cls.categories).toContain('purchase');
  });
  it('applies site-specific patterns', () => {
    const cls = engine.classify(['Purge all records'], { url: 'https://admin.example.com/' });
    expect(cls.categories).toContain('destructive');
  });
  it('does not apply site rules to unrelated origins', () => {
    const cls = engine.classify(['Continue'], { url: 'https://other.example.org/' });
    expect(cls.consequential).toBe(false);
  });
  it('matchSite returns the first matching rule', () => {
    expect(engine.matchSite('https://shop.example.com/x')?.match).toBe('shop.example.com');
    expect(engine.matchSite('https://unrelated.test/')).toBeUndefined();
    expect(engine.matchSite(undefined)).toBeUndefined();
  });
});

describe('SecurityPolicyEngine — localisation tables', () => {
  const engine = new SecurityPolicyEngine();

  it('classifies French consequential keywords', () => {
    const cls = engine.classify(['Supprimer mon compte'], { locale: 'fr' });
    expect(cls.consequential).toBe(true);
    expect(cls.categories).toContain('account-deletion');
  });
  it('classifies Spanish purchase keywords', () => {
    const cls = engine.classify(['Finalizar compra'], { locale: 'es' });
    expect(cls.categories).toContain('purchase');
  });
  it('classifies Chinese destructive keywords', () => {
    const cls = engine.classify(['删除账户'], { locale: 'zh' });
    expect(cls.categories).toContain('account-deletion');
  });
  it('falls back from a regional locale to the base language', () => {
    const cls = engine.classify(['Supprimer mon compte'], { locale: 'fr-CA' });
    expect(cls.categories).toContain('account-deletion');
  });
  it('does not apply localisation when no locale is given', () => {
    const cls = engine.classify(['Supprimer mon compte']);
    expect(cls.consequential).toBe(false);
  });
  it('exposes the built-in localisation tables', () => {
    const locales = engine.getLocalizations().map((l) => l.locale);
    expect(locales).toContain('fr');
    expect(locales).toContain('es');
    expect(locales).toContain('zh');
    expect(locales.length).toBe(DEFAULT_LOCALIZATIONS.length);
  });
});

describe('SecurityPolicyEngine — priority and merging', () => {
  const engine = new SecurityPolicyEngine({
    sites: [{ match: 'shop.example.com', categories: ['purchase'] }],
  });
  it('merges hint, site rules and default keywords', () => {
    const cls = engine.classify(['Delete'], { url: 'https://shop.example.com/', hint: true, locale: 'fr' });
    expect(cls.categories).toContain('destructive'); // from default keyword
    expect(cls.categories).toContain('purchase'); // from site rule
    // destructive comes from the default "delete" keyword
    expect(cls.consequential).toBe(true);
  });
  it('dedupes reasons', () => {
    const cls = engine.classify(['delete'], { hint: true, url: 'https://shop.example.com/' });
    const deleteReasons = cls.reasons.filter((r) => r.includes('destructive'));
    expect(deleteReasons.length).toBeGreaterThanOrEqual(1);
    expect(new Set(cls.reasons).size).toBe(cls.reasons.length);
  });
});

describe('SecurityPolicyEngine — addSiteRule', () => {
  it('adds a rule after construction', () => {
    const engine = new SecurityPolicyEngine();
    engine.addSiteRule({ match: 'news.example.com', categories: ['publishing'] });
    const cls = engine.classify(['Read more'], { url: 'https://news.example.com/article' });
    expect(cls.categories).toContain('publishing');
  });
});
