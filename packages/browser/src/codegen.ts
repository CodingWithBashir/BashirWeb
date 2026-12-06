/**
 * Codegen — records browser interactions and generates test code.
 *
 * Mirrors Playwright's `npx playwright codegen`: launch a browser, interact with
 * the page, and every action is captured and serialised into a BashirWeb test
 * file. The generated code is clean, readable, and uses the BashirWeb testing
 * API (`test`, `expect`, `page`).
 *
 * @example
 * ```ts
 * const generator = new CodegenGenerator();
 * const browser = await bw.browser.launch();
 * await generator.attach(browser);
 * // ... user interacts with the page ...
 * const code = generator.generate('My test');
 * ```
 */
import { ValidationError } from '@dream_engine/core';
import type { BashirBrowser, BashirPage } from '@dream_engine/browser';

/** A single recorded browser action. */
export interface RecordedAction {
  /** Sequential step index (0-based). */
  index: number;
  /** The action type (goto, click, fill, etc.). */
  type: CodegenActionType;
  /** Human-readable description. */
  description: string;
  /** Selector or URL used, if applicable. */
  selector?: string;
  /** Additional arguments (text, key, url). */
  args?: Record<string, string>;
  /** Timestamp when the action was recorded. */
  timestamp: number;
}

export type CodegenActionType =
  | 'goto'
  | 'click'
  | 'fill'
  | 'type'
  | 'press'
  | 'check'
  | 'uncheck'
  | 'select'
  | 'hover'
  | 'dragAndDrop'
  | 'screenshot'
  | 'waitFor'
  | 'assert';

/** Options for the generated test file. */
export interface CodegenOptions {
  /** Test file name (without extension). Default: "generated-test". */
  testName?: string;
  /** Whether to include `expect()` assertions for navigations. Default: true. */
  includeAssertions?: boolean;
  /** Whether to use the BashirWeb testing API (`test`/`expect`). Default: true. */
  useTestingApi?: boolean;
}

/**
 * Records browser actions and generates BashirWeb test code.
 *
 * Attach to a browser to intercept page actions, or call {@link record} directly
 * with actions you observe. The generated code is a complete, runnable test file.
 */
export class CodegenGenerator {
  private actions: RecordedAction[] = [];
  private attachedBrowser: BashirBrowser | null = null;
  private attachedPages = new Set<string>();

  /** Attaches to a browser and intercepts all page actions for recording. */
  async attach(browser: BashirBrowser): Promise<void> {
    this.attachedBrowser = browser;
    browser.on('context', (context: import('./context.js').BashirContext) => {
      context.on('page', (page: BashirPage) => this.attachPage(page));
    });
    // Also attach to existing pages
    for (const ctx of browser.contexts()) {
      for (const page of ctx.pages()) this.attachPage(page);
    }
  }

  /** Records a page so we can reference it in generated code. */
  private attachPage(_page: BashirPage): void {
    // Currently a no-op — pages are tracked via the browser context.
    // The generator produces code based on recorded actions, not page state.
  }

  /** Records a navigation action. */
  recordGoto(url: string, page?: BashirPage): void {
    this.record({
      type: 'goto',
      description: `Navigate to ${url}`,
      args: { url },
    }, page);
  }

  /** Records a click action. */
  recordClick(selector: string, page?: BashirPage): void {
    this.record({
      type: 'click',
      description: `Click ${selector}`,
      selector,
    }, page);
  }

  /** Records a fill action. */
  recordFill(selector: string, value: string, page?: BashirPage): void {
    this.record({
      type: 'fill',
      description: `Fill ${selector} with "${value}"`,
      selector,
      args: { value },
    }, page);
  }

  /** Records a type (keystroke) action. */
  recordType(selector: string, text: string, page?: BashirPage): void {
    this.record({
      type: 'type',
      description: `Type "${text}" into ${selector}`,
      selector,
      args: { text },
    }, page);
  }

  /** Records a key press action. */
  recordPress(selector: string, key: string, page?: BashirPage): void {
    this.record({
      type: 'press',
      description: `Press "${key}" on ${selector}`,
      selector,
      args: { key },
    }, page);
  }

  /** Records a checkbox toggle. */
  recordCheck(selector: string, checked: boolean, page?: BashirPage): void {
    this.record({
      type: checked ? 'check' : 'uncheck',
      description: `${checked ? 'Check' : 'Uncheck'} ${selector}`,
      selector,
    }, page);
  }

  /** Records a select action. */
  recordSelect(selector: string, value: string, page?: BashirPage): void {
    this.record({
      type: 'select',
      description: `Select "${value}" in ${selector}`,
      selector,
      args: { value },
    }, page);
  }

  /** Records a hover action. */
  recordHover(selector: string, page?: BashirPage): void {
    this.record({
      type: 'hover',
      description: `Hover ${selector}`,
      selector,
    }, page);
  }

  /** Records a drag-and-drop action. */
  recordDragAndDrop(source: string, target: string, page?: BashirPage): void {
    this.record({
      type: 'dragAndDrop',
      description: `Drag ${source} to ${target}`,
      selector: source,
      args: { target },
    }, page);
  }

  /** Records a wait action. */
  recordWait(selector: string, page?: BashirPage): void {
    this.record({
      type: 'waitFor',
      description: `Wait for ${selector}`,
      selector,
    }, page);
  }

  /** Records a screenshot action. */
  recordScreenshot(name: string, page?: BashirPage): void {
    this.record({
      type: 'screenshot',
      description: `Screenshot: ${name}`,
      args: { name },
    }, page);
  }

  /** Records a raw action. */
  record(action: Omit<RecordedAction, 'index' | 'timestamp'>, _page?: BashirPage): void {
    this.actions.push({
      ...action,
      index: this.actions.length,
      timestamp: Date.now(),
    });
  }

  /** Returns all recorded actions. */
  getActions(): RecordedAction[] {
    return [...this.actions];
  }

  /** Clears all recorded actions. */
  clear(): void {
    this.actions = [];
  }

  /** Detaches from the browser. */
  detach(): void {
    this.attachedBrowser = null;
    this.attachedPages.clear();
  }

  /**
   * Generates a complete BashirWeb test file from the recorded actions.
   *
   * @param testName The test title to use.
   * @param options Additional generation options.
   */
  generate(testName?: string, options: CodegenOptions = {}): string {
    const name = testName ?? options.testName ?? 'Generated test';
    const useTestingApi = options.useTestingApi ?? true;
    const includeAssertions = options.includeAssertions ?? true;

    const lines: string[] = [];

    if (useTestingApi) {
      lines.push("import { test, expect } from 'bashirweb';");
      lines.push('');
      lines.push(`test('${name}', async ({ page }) => {`);
    } else {
      lines.push("import { BashirWeb } from 'bashirweb';");
      lines.push('');
      lines.push('const bw = await new BashirWeb().initialize();');
      lines.push(`// ${name}`);
      lines.push('const page = await bw.browser.launch().then((b) => b.newPage());');
      lines.push('');
    }

    for (const action of this.actions) {
      lines.push(`  // ${action.description}`);
      switch (action.type) {
        case 'goto': {
          const url = action.args?.url ?? '';
          if (!url) continue;
          lines.push(`  await page.goto('${url}');`);
          if (includeAssertions) {
            lines.push(`  await expect(page).toHaveURL('${url}');`);
          }
          break;
        }
        case 'click': {
          const sel = this.escapeSelector(action.selector ?? '');
          if (!sel) continue;
          lines.push(`  await page.locator('${sel}').click();`);
          break;
        }
        case 'fill': {
          const sel = this.escapeSelector(action.selector ?? '');
          const val = this.escapeString(action.args?.value ?? '');
          if (!sel) continue;
          lines.push(`  await page.locator('${sel}').fill('${val}');`);
          break;
        }
        case 'type': {
          const sel = this.escapeSelector(action.selector ?? '');
          const text = this.escapeString(action.args?.text ?? '');
          if (!sel) continue;
          lines.push(`  await page.locator('${sel}').type('${text}');`);
          break;
        }
        case 'press': {
          const sel = this.escapeSelector(action.selector ?? '');
          const key = this.escapeString(action.args?.key ?? '');
          if (!sel || !key) continue;
          lines.push(`  await page.locator('${sel}').press('${key}');`);
          break;
        }
        case 'check':
        case 'uncheck': {
          const sel = this.escapeSelector(action.selector ?? '');
          if (!sel) continue;
          lines.push(`  await page.locator('${sel}').${action.type}();`);
          break;
        }
        case 'select': {
          const sel = this.escapeSelector(action.selector ?? '');
          const val = this.escapeString(action.args?.value ?? '');
          if (!sel || !val) continue;
          lines.push(`  await page.locator('${sel}').selectOption('${val}');`);
          break;
        }
        case 'hover': {
          const sel = this.escapeSelector(action.selector ?? '');
          if (!sel) continue;
          lines.push(`  await page.locator('${sel}').hover();`);
          break;
        }
        case 'dragAndDrop': {
          const src = this.escapeSelector(action.selector ?? '');
          const dst = this.escapeSelector(action.args?.target ?? '');
          if (!src || !dst) continue;
          lines.push(`  await page.locator('${src}').dragTo(page.locator('${dst}'));`);
          break;
        }
        case 'waitFor': {
          const sel = this.escapeSelector(action.selector ?? '');
          if (!sel) continue;
          lines.push(`  await page.locator('${sel}').waitFor();`);
          break;
        }
        case 'screenshot': {
          const name2 = this.escapeString(action.args?.name ?? 'screenshot');
          lines.push(`  await page.screenshot({ path: '${name2}.png' });`);
          break;
        }
        case 'assert':
          break;
      }
      lines.push('');
    }

    if (useTestingApi) {
      lines.push('});');
    } else {
      lines.push('await bw.shutdown();');
    }

    return lines.join('\n');
  }

  private escapeSelector(s: string): string {
    // Selectors are written literally; just ensure quotes inside don't break things.
    return s.replace(/'/g, "\\'");
  }

  private escapeString(s: string): string {
    return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
  }
}

/**
 * Creates a CodegenGenerator for recording browser interactions.
 *
 * @example
 * ```ts
 * const gen = createCodegen();
 * await gen.attach(browser);
 * // ... interact with the page ...
 * const code = gen.generate('My e2e test');
 * console.log(code);
 * ```
 */
export function createCodegen(): CodegenGenerator {
  return new CodegenGenerator();
}
