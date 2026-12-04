import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AmbiguousElementError,
  ApprovalRequiredError,
  ElementNotFoundError,
  TimeoutError,
  ValidationError,
  getTestIdAttribute,
  setTestIdAttribute,
  type BashirFrame,
  type BashirPage,
  type DialogEvent,
} from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;
let tmp: string;

beforeAll(async () => {
  fx = await startFixtureServer();
  tmp = mkdtempSync(join(tmpdir(), 'bw-loc-'));
  env = await createTestBw();
});

afterAll(async () => {
  await env?.cleanup();
  await fx?.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function open(path = '/locators.html'): Promise<BashirPage> {
  return env.bw.openPage(`${fx.url}${path}`);
}

describe('BashirLocator', () => {
  it('composes getBy*, filter (hasText, has, hasNot, visible), nth/first/last and and/or', async () => {
    const page = await open();
    const cards = page.locator('.card');
    expect(await cards.count()).toBe(3);
    expect(await cards.first().locator('h2').textContent()).toBe('Apple');
    expect(await cards.last().locator('h2').textContent()).toBe('Pear');
    expect(await cards.nth(1).locator('h2').textContent()).toBe('Carrot');
    expect(await cards.filter({ hasText: 'Fruit' }).count()).toBe(2);
    expect(await cards.filter({ hasNotText: 'Fruit' }).locator('h2').textContent()).toBe('Carrot');
    expect(
      await cards
        .filter({ has: page.locator('.badge') })
        .locator('h2')
        .textContent(),
    ).toBe('Carrot');
    expect(await cards.filter({ hasNot: page.locator('.badge') }).count()).toBe(2);
    expect(await cards.filter({ hasText: /pear/i }).getByRole('button', { name: 'Add to list' }).count()).toBe(1);
    expect(await page.getByRole('heading', { level: 2 }).allTextContents()).toEqual(['Apple', 'Carrot', 'Pear']);
    expect(await page.getByText('Vegetable').count()).toBe(1);
    expect(await page.getByPlaceholder('Search produce').getAttribute('id')).toBe('q');
    expect(await page.getByAltText('Basket logo').count()).toBe(1);
    expect(await page.getByTitle('Total count').textContent()).toBe('3');
    expect(await page.getByTestId('card-pear').locator('h2').textContent()).toBe('Pear');
    expect(await page.getByTestId(/^card-/).count()).toBe(3);
    expect(await page.locator('h2').and(page.getByText('Apple')).count()).toBe(1);
    expect(await page.locator('#q').or(page.locator('#total')).count()).toBe(2);
    const all = await page.getByRole('heading', { level: 2 }).all();
    expect(all).toHaveLength(3);
    expect(await all[2]!.textContent()).toBe('Pear');
    expect(String(cards.nth(1))).toContain('.card');
    await page.close();
  });

  it('enforces strict mode for actions and single-element queries', async () => {
    const page = await open();
    const buttons = page.getByRole('button', { name: 'Add to list' });
    await expect(buttons.click({ timeout: 2000 })).rejects.toBeInstanceOf(AmbiguousElementError);
    await expect(buttons.textContent({ timeout: 2000 })).rejects.toBeInstanceOf(AmbiguousElementError);
    await expect(page.locator('#does-not-exist').click({ timeout: 300 })).rejects.toSatisfy(
      (e: unknown) => e instanceof ElementNotFoundError || e instanceof TimeoutError,
    );
    await page.locator('.card').filter({ hasText: 'Carrot' }).getByRole('button').click();
    expect(await page.locator('#picked').textContent()).toBe('Carrot');
    await page.close();
  });

  it('performs actions and state queries with auto-wait', async () => {
    const page = await open();
    const q = page.getByPlaceholder('Search produce');
    await q.fill('apples');
    expect(await q.inputValue()).toBe('apples');
    await q.clear();
    expect(await q.inputValue()).toBe('');
    await q.pressSequentially('kiwi');
    expect(await q.inputValue()).toBe('kiwi');
    expect(await q.isVisible()).toBe(true);
    expect(await q.isEditable()).toBe(true);
    expect(await q.isEnabled()).toBe(true);
    expect(await page.locator('#missing').isVisible()).toBe(false);
    expect(await page.locator('#missing').isHidden()).toBe(true);
    await page.locator('#dbl').dblclick();
    expect(await page.locator('#dbl').textContent()).toBe('Double 1');
    await page.locator('#hover-target').hover();
    expect(await page.locator('#hover-out').textContent()).toBe('hovered');
    const box = await page.locator('#pad').boundingBox();
    expect(box?.width).toBeGreaterThan(100);
    // Auto-wait: the element appears after the action starts.
    await page.evaluate(() => setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<p id="late">late</p>'), 200));
    expect(await page.locator('#late').textContent({ timeout: 5000 })).toBe('late');
    await page.locator('#late').waitFor({ state: 'visible' });
    await page.evaluate(() => document.getElementById('late')?.remove());
    await page.locator('#late').waitFor({ state: 'detached' });
    expect((await page.locator('#q').screenshot()).subarray(1, 4).toString()).toBe('PNG');
    await page.close();
  });

  it('uses the configured or process-wide test id attribute', async () => {
    const page = await open();
    expect(getTestIdAttribute()).toBe('data-testid');
    setTestIdAttribute('data-qa');
    try {
      expect(await page.getByTestId('custom-id').textContent()).toBe('Custom attribute');
      expect(await page.getByTestId('card-apple').count()).toBe(0);
    } finally {
      setTestIdAttribute('data-testid');
    }
    expect(() => setTestIdAttribute('bad attr')).toThrow(TypeError);
    await page.close();
    const custom = await createTestBw({ browser: { testIdAttribute: 'data-qa' } });
    try {
      const p = await custom.bw.openPage(`${fx.url}/locators.html`);
      expect(await p.getByTestId('custom-id').count()).toBe(1);
    } finally {
      await custom.cleanup();
    }
  });

  it('guards consequential locator actions when asked (per call or via security.approval.guardSelectors)', async () => {
    const page = await open();
    const del = page.getByRole('button', { name: 'Delete everything' });
    await expect(del.click({ guardConsequential: true })).rejects.toBeInstanceOf(ApprovalRequiredError);
    expect(await page.locator('#picked').textContent()).toBe('none');
    // Harmless elements are not gated even when guarding.
    await page.locator('#dbl').click({ guardConsequential: true });
    // Local locators stay opt-in, like page.click().
    await del.click();
    expect(await page.locator('#picked').textContent()).toBe('deleted');
    await page.close();

    const guarded = await createTestBw({ security: { approval: { guardSelectors: true } } });
    try {
      const p = await guarded.bw.openPage(`${fx.url}/guard.html`);
      await expect(p.locator('#wipe').click()).rejects.toBeInstanceOf(ApprovalRequiredError);
      await expect(p.locator('#memo').press('Enter')).resolves.toBeUndefined();
      await expect(p.locator('#amount').press('Enter')).rejects.toBeInstanceOf(ApprovalRequiredError);
      await p.locator('#ok').click();
      expect(await p.locator('#log').textContent()).toBe('details');
      // Frame locators share the page's guard.
      expect(await p.mainFrame().locator('#wipe').count()).toBe(1);
      await expect(p.mainFrame().locator('#wipe').click()).rejects.toBeInstanceOf(ApprovalRequiredError);
    } finally {
      await guarded.cleanup();
    }
  });
});

describe('frames and frame locators', () => {
  it('reaches iframe content through frameLocator, frames() and the frame tree', async () => {
    const page = await open('/frames.html');
    const inner = page.frameLocator('iframe[name="inner"]');
    await inner.getByLabel('City').fill('Kigali');
    expect(await inner.locator('#echo').textContent()).toBe('Kigali');
    expect(await page.locator('iframe').contentFrame().locator('#city').inputValue()).toBe('Kigali');
    expect(await inner.owner().getAttribute('title')).toBe('Inner form');
    const main = page.mainFrame();
    expect(main.isMain()).toBe(true);
    expect(main.parentFrame()).toBeNull();
    const children = main.childFrames();
    expect(children.map((f) => f.name())).toEqual(['inner']);
    const child = children[0]!;
    expect(child.parentFrame()?.isMain()).toBe(true);
    await child.waitForLoadState('load');
    expect(await child.getByRole('textbox', { name: 'City' }).inputValue()).toBe('Kigali');
    expect(await child.evaluate(() => document.title)).toBe('Inner frame');
    expect((await page.frame('inner')).url()).toContain('/frame-inner.html');
    await page.close();
  });
});

describe('page events', () => {
  it('delivers console, request/response and load events with on/once/off and waitForEvent', async () => {
    const page = await open();
    const messages: string[] = [];
    const off = page.on('console', (m) => void messages.push(m.text));
    let onceCount = 0;
    page.once('console', () => void onceCount++);
    const wait = page.waitForEvent('console', { predicate: (m) => m.text.includes('hello') });
    await page.locator('#say').click();
    expect((await wait).text).toBe('hello from page');
    await page.locator('#say').click();
    await expect.poll(() => messages.length).toBe(2);
    expect(onceCount).toBe(1);
    off();
    await page.locator('#say').click();
    await new Promise((r) => setTimeout(r, 200));
    expect(messages).toHaveLength(2);

    const urls: string[] = [];
    page.on('request', (r) => void urls.push(r.url));
    const response = page.waitForEvent('response', { predicate: (r) => r.url.endsWith('/locators.html') });
    const loaded = page.waitForEvent('load');
    await page.reload();
    expect((await response).status).toBe(200);
    await loaded;
    expect(urls.some((u) => u.endsWith('/locators.html'))).toBe(true);
    await expect(page.waitForEvent('popup', { timeout: 200 })).rejects.toBeInstanceOf(TimeoutError);
    await page.close();
  });

  it('lets dialog listeners accept or dismiss, and falls back to safe defaults when unhandled', async () => {
    const page = await open();
    const seen: string[] = [];
    const off = page.on('dialog', async (d: DialogEvent) => {
      seen.push(`${d.type}:${d.message}`);
      await d.accept();
      await expect(d.dismiss()).rejects.toBeInstanceOf(ValidationError);
    });
    await page.locator('#ask').click();
    await expect.poll(() => page.locator('#answer').textContent()).toBe('yes');
    off();
    // waitForEvent callers handle the dialog after their promise resolves.
    const next = page.waitForEvent('dialog');
    const clicked = page.locator('#ask').click();
    const dialog = await next;
    await dialog.dismiss();
    await clicked;
    await expect.poll(() => page.locator('#answer').textContent()).toBe('no');
    // A listener that ignores the dialog: confirm falls back to dismiss, alert to accept.
    const ignore = page.on('dialog', () => undefined);
    await page.locator('#ask').click();
    await expect.poll(() => page.locator('#answer').textContent()).toBe('no');
    await page.locator('#alerting').click();
    await expect.poll(() => page.locator('#answer').textContent()).toBe('alerted');
    ignore();
    expect(seen).toEqual(['confirm:Proceed?']);
    expect(page.dialogs.history.map((d) => d.action)).toEqual(['accepted', 'dismissed', 'dismissed', 'accepted']);
    await page.close();
  });

  it('emits popup, frameattached, framenavigated, download and close', async () => {
    const page = await open();
    const popup = page.waitForEvent('popup');
    const ctxPage = page.context.waitForEvent('page');
    await page.locator('#popup').click();
    const pop = await popup;
    expect(await ctxPage).toBe(pop);
    await pop.waitForLoadState('load');
    expect(pop.url()).toContain('/frame-inner.html');
    const popClosed = pop.waitForEvent('close');
    await pop.close();
    await popClosed;

    const attached = page.waitForEvent('frameattached');
    const navigated = page.waitForEvent('framenavigated', { predicate: (f: BashirFrame) => f.name() === 'late' });
    await page.locator('#add-frame').click();
    expect(await attached).toBeTruthy();
    expect((await navigated).url()).toContain('/frame-inner.html');

    const download = page.waitForEvent('download');
    await page.locator('#dl').click();
    const rec = await download;
    expect(rec.suggestedFilename).toBe('report.csv');
    await expect.poll(() => page.downloads.list().find((d) => d.id === rec.id)?.status).toBe('completed');
    const target = join(tmp, 'saved', 'copy.csv');
    expect(await page.downloads.saveAs(rec.id, target)).toBe(target);
    expect(readFileSync(target, 'utf8')).toContain('north,120');
    const original = page.downloads.list().find((d) => d.id === rec.id)!.path!;
    await page.downloads.delete(rec.id);
    expect(existsSync(original)).toBe(false);
    await expect(page.downloads.saveAs(rec.id, target)).rejects.toBeInstanceOf(ValidationError);
    await expect(page.downloads.delete('nope')).rejects.toBeInstanceOf(ValidationError);
    await page.close();
  });

  it('emits browser context events and context close', async () => {
    const browser = await env.bw.local.browsers.launch();
    const contexts: string[] = [];
    const off = browser.on('context', (c) => void contexts.push(c.id));
    const ctx = await browser.newContext();
    expect(contexts).toEqual([ctx.id]);
    off();
    const pages: string[] = [];
    ctx.on('page', (p) => void pages.push(p.id));
    const p = await ctx.newPage();
    expect(pages).toEqual([p.id]);
    const closed = ctx.waitForEvent('close');
    await ctx.close();
    await closed;
    await browser.close();
  });
});

describe('keyboard, mouse and navigation primitives', () => {
  it('drives keyboard chords, mouse down/up at coordinates, and back/forward/reload', async () => {
    const page = await open();
    await page.locator('#kb').focus();
    await page.keyboard.press('Control+KeyA');
    expect(await page.locator('#kb-out').textContent()).toBe('Ctrl+a');
    await page.keyboard.down('Shift');
    await page.keyboard.press('KeyB');
    await page.keyboard.up('Shift');
    expect(await page.locator('#kb-out').textContent()).toBe('Shift+B');
    await page.keyboard.type('xy');
    await page.keyboard.insertText('z');
    expect(await page.locator('#kb').inputValue()).toBe('Bxyz');
    const box = (await page.locator('#pad').boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 30);
    await page.mouse.down();
    await page.mouse.up();
    // offsetX/Y exclude the 1px border; engines round fractional box positions differently (Firefox: 18).
    const [, x, y] = /^down:(\d+),(\d+) up$/.exec((await page.locator('#pad-out').textContent()) ?? '') ?? [];
    expect(Math.abs(Number(x) - 19)).toBeLessThanOrEqual(2);
    expect(Math.abs(Number(y) - 29)).toBeLessThanOrEqual(2);
    await page.goto(`${fx.url}/frames.html`);
    expect((await page.back())?.url).toContain('/locators.html');
    expect((await page.forward())?.url).toContain('/frames.html');
    expect((await page.reload()).url).toContain('/frames.html');
    await page.close();
  });
});

describe('context.request (cookie jar shared with the browser)', () => {
  it('sends page cookies, stores API cookies for pages, and keeps the network policy', async () => {
    const page = await open();
    await page.context.addCookies([{ name: 'fromPage', value: 'p1', url: fx.url }]);
    const api = await page.request();
    expect(await page.context.request()).toBe(api);
    const first = await api.get(`${fx.url}/api/echo?setCookie=fromApi`);
    expect((first.json() as { headers: { cookie?: string } }).headers.cookie).toBe('fromPage=p1');
    const names = (await page.context.cookies(fx.url)).map((c) => c.name).sort();
    expect(names).toEqual(['fixture', 'fromPage']);
    await page.reload();
    expect(await page.evaluate(() => document.cookie)).toContain('fixture=fromApi');
    const second = await api.get(`${fx.url}/api/echo`);
    expect((second.json() as { headers: { cookie?: string } }).headers.cookie).toContain('fixture=fromApi');
    await page.context.clearCookies({ name: 'fixture' });
    expect((await page.context.cookies(fx.url)).map((c) => c.name)).toEqual(['fromPage']);
    await expect(api.cookies()).rejects.toBeInstanceOf(ValidationError);
    await page.close();
  });

  it('rejects cookies for other domains and blocks private hosts like the standalone client', async () => {
    const { parseSetCookie } = await import('bashirweb');
    expect(parseSetCookie('a=1; Domain=evil.example', 'http://shop.example/x')).toBeNull();
    expect(parseSetCookie('a=1; Domain=example.com', 'https://www.example.com/a/b')).toMatchObject({
      kind: 'set',
      cookie: { domain: '.example.com', path: '/a' },
    });
    expect(parseSetCookie('a=1; Max-Age=0', 'https://example.com/')).toMatchObject({ kind: 'delete', name: 'a' });
    expect(parseSetCookie('a=1; Secure', 'http://example.com/')).toBeNull();
    expect(parseSetCookie('novalue', 'http://example.com/')).toBeNull();

    const strict = await createTestBw({ network: { allowPrivateNetwork: false, allowLocalhost: false } });
    try {
      const ctx = await (await strict.bw.local.browsers.launch()).newContext();
      const api = await ctx.request();
      await expect(api.get(`${fx.url}/api/echo`)).rejects.toThrow();
      await ctx.close();
    } finally {
      await strict.cleanup();
    }
  });

  it('answers HTTP Basic challenges with setHTTPCredentials, scoped to an origin', async () => {
    const page = await open();
    await expect(page.context.setHTTPCredentials({ username: 'u', password: 'p', origin: 'not a url' })).rejects.toBeInstanceOf(ValidationError);
    expect((await page.goto(`${fx.url}/auth/basic`)).status).toBe(401);
    await page.context.setHTTPCredentials({ username: 'ada', password: 'lovelace', origin: fx.url });
    const ok = await page.goto(`${fx.url}/auth/basic`);
    expect(ok.status).toBe(200);
    expect(await page.locator('body').textContent()).toContain('welcome ada');
    await page.close();
  });
});

describe('context mocks, request.fetch() and unmock', () => {
  it('applies context mocks to every page (page mocks first) and removes them by handler', async () => {
    const page = await open('/features.html');
    const ctx = page.context;
    const contextHandler = () => ({ fulfill: { json: { message: 'from-context' } } });
    await ctx.mock('**/api/data.json', contextHandler);
    expect(ctx.mockCount).toBe(1);
    await page.locator('#load-data').click();
    await expect.poll(() => page.locator('#data-status').textContent()).toBe('loaded:from-context');

    const second = await ctx.newPage();
    await second.goto(`${fx.url}/features.html`);
    await second.locator('#load-data').click();
    await expect.poll(() => second.locator('#data-status').textContent()).toBe('loaded:from-context');

    const pageHandler = { json: { message: 'from-page' } };
    await page.mock('**/api/data.json', pageHandler);
    await page.locator('#load-data').click();
    await expect.poll(() => page.locator('#data-status').textContent()).toBe('loaded:from-page');
    expect(await page.unmock('**/api/data.json', { json: {} })).toBe(0);
    expect(await page.unmock('**/api/data.json', pageHandler)).toBe(1);
    await page.locator('#load-data').click();
    await expect.poll(() => page.locator('#data-status').textContent()).toBe('loaded:from-context');

    expect(await ctx.unmock('**/api/data.json', contextHandler)).toBe(1);
    await page.locator('#load-data').click();
    await expect.poll(() => page.locator('#data-status').textContent()).not.toContain('from-');
    await second.close();
    await page.close();
  });

  it('fetches the real response inside a handler and patches it, with the policy still enforced', async () => {
    const page = await open('/features.html');
    await page.context.addCookies([{ name: 'jar', value: 'shared', url: fx.url }]);
    let seenCookie: string | undefined;
    await page.mock('**/api/data.json', async (request) => {
      const res = await request.fetch({ url: `${fx.url}/api/echo?from=mock` });
      const data = res.json<{ method: string; query: { from: string }; headers: { cookie?: string } }>();
      seenCookie = data.headers.cookie;
      return { fulfill: { response: res, json: { message: `${data.method}-${data.query.from}+patched` } } };
    });
    await page.locator('#load-data').click();
    await expect.poll(() => page.locator('#data-status').textContent()).toBe('loaded:GET-mock+patched');
    expect(seenCookie).toBe('jar=shared');
    // A throwing handler fails the request instead of hanging it.
    await page.mock('**/api/data.json', () => {
      throw new Error('boom');
    });
    await page.locator('#load-data').click();
    await expect.poll(() => page.locator('#data-status').textContent()).toBe('failed');
    await page.close();

    const strict = await createTestBw({ network: { allowPrivateNetwork: false, allowLocalhost: false } });
    try {
      const p = await strict.bw.openPage('about:blank');
      let error: unknown = null;
      await p.mock('https://example.invalid/**', async (request) => {
        try {
          await request.fetch({ url: `${fx.url}/api/echo` });
        } catch (e) {
          error = e;
        }
        return { fulfill: { body: 'ok' } };
      });
      await p.evaluate(() => fetch('https://example.invalid/x').catch(() => null));
      await expect.poll(() => (error as Error | null)?.name ?? null).toBe('SecurityError');
    } finally {
      await strict.cleanup();
    }
  });
});

describe('frame selector shorthands', () => {
  it('acts inside an iframe through frame.<action>(selector) with strictness', async () => {
    const page = await open('/frames.html');
    const frame = await page.frame('inner');
    await frame.focus('#city');
    await frame.type('#city', 'Huye');
    await frame.press('#city', 'End');
    expect(await frame.inputValue('#city')).toBe('Huye');
    expect(await frame.innerText('#echo')).toBe('Huye');
    expect(await frame.getAttribute('#city', 'name')).toBe('city');
    expect(await frame.isVisible('#city')).toBe(true);
    expect(await frame.isEditable('#city')).toBe(true);
    expect(await frame.isHidden('#nope')).toBe(true);
    await frame.waitForSelector('#echo', { state: 'attached' });
    await frame.hover('#city');
    await frame.dispatchEvent('#city', 'input');
    await frame.waitForTimeout(1);
    await expect(frame.waitForTimeout(-1)).rejects.toBeInstanceOf(ValidationError);
    await expect(frame.innerText('input, p', { timeout: 1000 })).rejects.toBeInstanceOf(AmbiguousElementError);
    await page.close();
  });
});

describe('promise-returning methods never throw synchronously (R5)', () => {
  it('rejects instead of throwing for closed pages, closed contexts and invalid selectors', async () => {
    const page = await open('/frames.html');
    const frame = page.mainFrame();
    let reload: Promise<unknown> | undefined;
    expect(() => void (reload = frame.isVisible(''))).not.toThrow();
    await expect(reload).rejects.toBeInstanceOf(ValidationError);
    const ctx = page.context;
    await page.close();
    let p: Promise<unknown> | undefined;
    expect(() => void (p = page.reload())).not.toThrow();
    await expect(p).rejects.toThrow();
    expect(() => void (p = page.back())).not.toThrow();
    await expect(p).rejects.toThrow();
    await ctx.close();
    expect(() => void (p = ctx.addCookies([{ name: 'a', value: 'b', url: fx.url }]))).not.toThrow();
    await expect(p).rejects.toThrow();
    expect(() => void (p = ctx.request())).not.toThrow();
    await expect(p).rejects.toThrow();
    expect(() => void (p = ctx.mock('**/*', { body: 'x' }))).not.toThrow();
    await expect(p).rejects.toThrow();
  });
});
