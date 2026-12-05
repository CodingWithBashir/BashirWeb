import { ValidationError, WorkflowError } from '@dream_engine/core';
import type { BashirContext, BashirPage, StorageState, Target } from '@dream_engine/browser';
import { resolveSafePath } from '@dream_engine/security';
import type { ActionStep, Condition, ElementRef, StepContext, WorkflowHost } from '@dream_engine/workflow';

function toTarget(t: ElementRef['target']): Target {
  return t as Target;
}

function matchesUrl(url: string, pattern: string): boolean {
  const re = /^\/(.+)\/([a-z]*)$/.exec(pattern);
  if (re) {
    try {
      return new RegExp(re[1]!, re[2]).test(url);
    } catch {
      throw new ValidationError(`Invalid regular expression: ${pattern}`);
    }
  }
  return url.includes(pattern);
}

/** Executes workflow steps against a browser context (tabs are tracked; the active tab receives actions). */
export class BrowserWorkflowHost implements WorkflowHost {
  private active: BashirPage | null;

  constructor(
    private readonly context: BashirContext,
    private readonly options: { screenshotsDir: string; initialPage?: BashirPage },
  ) {
    this.active = options.initialPage ?? context.pages()[0] ?? null;
  }

  /** The tab currently receiving actions. */
  get page(): BashirPage | null {
    return this.active && !this.active.isClosed ? this.active : null;
  }

  private async current(): Promise<BashirPage> {
    if (this.page) return this.page;
    const open = this.context.pages().filter((p) => !p.isClosed);
    this.active = open.at(-1) ?? (await this.context.newPage());
    return this.active;
  }

  async execute(step: ActionStep, ctx: StepContext): Promise<unknown> {
    const timeout = ctx.timeout;
    const page = await this.current();
    const el = step as ElementRef;
    // Selector-based steps are classified on the real element, like smart steps. A step marked
    // `requireApproval` was already approved by the engine, so it is not asked twice.
    const guard = !step.requireApproval;
    const pick = <T>(smart: (t: Target) => Promise<T>, css: (sel: string) => Promise<T>): Promise<T> =>
      el.target !== undefined ? smart(toTarget(el.target)) : css(el.selector!);
    const assertOk = <R extends { success: boolean; error: { message: string } | null }>(r: R): R => {
      if (!r.success) throw new WorkflowError(r.error?.message ?? 'Action failed');
      return r;
    };
    switch (step.type) {
      case 'navigate': {
        const r = await page.goto(step.url, { timeout, ...(step.waitUntil ? { waitUntil: step.waitUntil } : {}) });
        return { url: r.url, status: r.status, ok: r.ok };
      }
      case 'back':
        return (await page.back({ timeout }))?.url ?? null;
      case 'forward':
        return (await page.forward({ timeout }))?.url ?? null;
      case 'reload':
        return (await page.reload({ timeout })).url;
      case 'click':
        return (
          assertOk(
            await pick(
              (t) =>
                page.smart.click(t, { timeout, ...(step.button ? { button: step.button } : {}), ...(step.clickCount ? { clickCount: step.clickCount } : {}) }),
              (sel) => page.click(sel, { timeout, guardConsequential: guard, ...(step.button ? { button: step.button } : {}) }),
            ),
          ).element ?? null
        );
      case 'hover':
        assertOk(
          await pick(
            (t) => page.smart.hover(t, { timeout }),
            (sel) => page.hover(sel, { timeout }),
          ),
        );
        return undefined;
      case 'type':
        assertOk(
          await pick(
            (t) => page.smart.type(t, step.text, { timeout, ...(step.delay ? { delay: step.delay } : {}) }),
            (sel) => page.type(sel, step.text, { timeout, ...(step.delay ? { delay: step.delay } : {}) }),
          ),
        );
        return undefined;
      case 'fill':
        assertOk(
          await pick(
            (t) => page.smart.fill(t, step.value, { timeout, ...(step.sensitive ? { sensitive: true } : {}) }),
            (sel) => page.fill(sel, step.value, { timeout }),
          ),
        );
        return undefined;
      case 'select':
        return (
          assertOk(
            await pick(
              (t) => page.smart.select(t, step.value, { timeout }),
              (sel) => page.select(sel, step.value, { timeout }),
            ),
          ).details ?? null
        );
      case 'check':
        assertOk(
          await pick(
            (t) => page.smart.check(t, { timeout }),
            (sel) => page.check(sel, { timeout, guardConsequential: guard }),
          ),
        );
        return undefined;
      case 'uncheck':
        assertOk(
          await pick(
            (t) => page.smart.uncheck(t, { timeout }),
            (sel) => page.uncheck(sel, { timeout, guardConsequential: guard }),
          ),
        );
        return undefined;
      case 'press':
        if (step.target !== undefined) assertOk(await page.smart.press(toTarget(step.target), step.key, { timeout }));
        else assertOk(await page.press(step.key, { timeout, guardConsequential: guard, ...(step.selector ? { selector: step.selector } : {}) }));
        return undefined;
      case 'fillForm': {
        const r = await page.smart.fillForm(step.data as Record<string, string>, { timeout, ...(step.form !== undefined ? { form: step.form } : {}) });
        return r;
      }
      case 'scroll':
        return (
          (
            await page.scroll({
              ...(step.to ? { to: step.to } : {}),
              ...(step.by ? { by: step.by } : {}),
              ...(step.selector ? { selector: step.selector } : {}),
            })
          ).details ?? null
        );
      case 'wait':
        await page.waitFor({
          timeout,
          ...(step.selector ? { selector: step.selector } : {}),
          ...(step.state ? { state: step.state } : {}),
          ...(step.text ? { text: step.text } : {}),
          ...(step.url ? { url: step.url } : {}),
          ...(step.time !== undefined ? { time: step.time } : {}),
          ...(step.networkIdle ? { networkIdle: true } : {}),
        });
        return undefined;
      case 'inspect':
        return page.inspect({ limit: step.limit ?? 50 });
      case 'extract': {
        const format = step.format ?? 'text';
        const o = { ...(step.selector ? { selector: step.selector } : {}), ...(step.mainContent !== undefined ? { mainContent: step.mainContent } : {}) };
        if (format === 'json') return page.extract({ ...o, format: 'json' });
        return page.extract({ ...o, format });
      }
      case 'screenshot': {
        const path = step.path ? resolveSafePath(this.options.screenshotsDir, step.path) : undefined;
        const shot = await page.screenshot({
          ...(step.fullPage ? { fullPage: true } : {}),
          ...(step.selector ? { selector: step.selector } : {}),
          ...(path ? { path } : {}),
        });
        return { path: path ?? null, width: shot.width, height: shot.height, bytes: shot.buffer.length };
      }
      case 'download': {
        const rec = await page.waitForDownload(async () => {
          const r =
            el.target !== undefined
              ? await page.smart.click(toTarget(el.target), { timeout })
              : await page.click(el.selector!, { timeout, guardConsequential: guard });
          assertOk(r);
        }, timeout);
        if (rec.status !== 'completed') throw new WorkflowError(`Download ${rec.status}: ${rec.reason ?? 'unknown reason'}`);
        return rec;
      }
      case 'upload':
        assertOk(
          await pick(
            (t) => page.smart.uploadFile(t, step.files, { timeout }),
            (sel) => page.uploadFile(sel, step.files, { timeout }),
          ),
        );
        return { files: Array.isArray(step.files) ? step.files.length : 1 };
      case 'newTab': {
        const p = await this.context.newPage();
        this.active = p;
        if (step.url) await p.goto(step.url, { timeout });
        return { index: this.context.pages().indexOf(p), url: p.url() };
      }
      case 'switchTab': {
        const pages = this.context.pages().filter((p) => !p.isClosed);
        const found = step.urlContains !== undefined ? pages.find((p) => p.url().includes(step.urlContains!)) : pages[step.index ?? pages.length - 1];
        if (!found)
          throw new WorkflowError(`No tab matches ${step.urlContains !== undefined ? `url containing "${step.urlContains}"` : `index ${step.index}`}`);
        this.active = found;
        await found.bringToFront();
        return { index: pages.indexOf(found), url: found.url() };
      }
      case 'closeTab': {
        const pages = this.context.pages().filter((p) => !p.isClosed);
        const p = step.index !== undefined ? pages[step.index] : page;
        if (!p) throw new WorkflowError(`No tab at index ${step.index}`);
        await p.close();
        if (p === this.active) this.active = null;
        return { remaining: pages.length - 1 };
      }
      default:
        throw new WorkflowError(`Unsupported step type ${(step as { type: string }).type}`);
    }
  }

  async evaluate(condition: Omit<Condition, 'all' | 'any' | 'not' | 'variable'>, ctx: StepContext): Promise<boolean> {
    const page = await this.current();
    if (condition.exists) {
      const ref = condition.exists;
      if (ref.target !== undefined) {
        const found = await page.smart.findAll(toTarget(ref.target), { timeout: Math.min(ctx.timeout, 2000) }).catch(() => []);
        return found.length > 0;
      }
      const loc = page.locator(ref.selector!);
      const n = await loc.count();
      for (let i = 0; i < Math.min(n, 20); i++) if ((await loc.nth(i).state()).visible) return true;
      return false;
    }
    if (condition.textContains !== undefined) {
      const text =
        (await page
          .locator('body')
          .innerText()
          .catch(() => '')) ?? '';
      return text.includes(condition.textContains);
    }
    if (condition.urlMatches !== undefined) return matchesUrl(page.url(), condition.urlMatches);
    if (condition.titleContains !== undefined) return (await page.title()).includes(condition.titleContains);
    throw new WorkflowError('Unsupported condition');
  }

  async snapshot(): Promise<unknown> {
    const page = this.page;
    const state = await this.context.storageState();
    return { url: page?.url() ?? null, cookies: state.cookies };
  }

  async restore(raw: unknown, ctx: StepContext): Promise<void> {
    const state = raw as { url: string | null; cookies: StorageState['cookies'] } | null;
    if (!state) return;
    if (state.cookies?.length) await this.context.addCookies(state.cookies);
    if (state.url && /^https?:/i.test(state.url)) {
      const page = await this.current();
      await page.goto(state.url, { timeout: ctx.timeout });
    }
  }
}
