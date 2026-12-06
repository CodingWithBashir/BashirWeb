/**
 * Component testing — mount and test UI components in isolation.
 *
 * Mirrors Playwright's Component Testing (`@playwright/experimental-ct-*`):
 * render a component into a page, interact with it, assert on its output.
 * Components are defined as framework-agnostic render functions that produce
 * HTML, so they work with any framework.
 *
 * @example
 * ```ts
 * const ct = createComponentTesting({ mount: mountButton });
 * await ct.mount(<MyButton label="Click me" />);
 * await ct.page.getByRole('button', { name: 'Click me' }).click();
 * await expect(ct.page.locator('button')).toHaveText('Clicked');
 * ```
 */
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Logger, type BashirWebConfig } from '@dream_engine/core';
import type { BashirBrowser, BashirPage } from '@dream_engine/browser';
import { createBrowserFixtures, disposeBrowserHost, type BrowserFixtureOptions } from './browser-fixtures.js';
import { resolveTestConfig } from './config.js';
import type { Attachment, TestInfo } from './types.js';

/** A function that renders a component to an HTML string. */
export type MountFn = (component: unknown) => string | Promise<string>;

/** Options for component testing. */
export interface ComponentTestingOptions {
  /** Config file path or false to skip discovery. */
  configFile?: string | false;
  /** Programmatic configuration. */
  config?: BashirWebConfig;
  /** Working directory. */
  cwd?: string;
  /** Browser engine. Default: 'chromium'. */
  engine?: 'chromium' | 'firefox' | 'webkit';
  /** Mount function that renders a component to HTML. */
  mount?: MountFn;
}

/**
 * A component test context: a browser page with component mounting capabilities.
 */
export class ComponentTestContext {
  readonly page: BashirPage;
  private mountedComponents: Array<{ name: string; html: string }> = [];
  private logger: Logger;
  private mountFn?: MountFn;

  constructor(page: BashirPage, logger: Logger, mountFn?: MountFn) {
    this.page = page;
    this.logger = logger;
    this.mountFn = mountFn;
  }

  /**
   * Mounts a component into the page by rendering it via the mount function
   * and injecting the HTML into the document body.
   *
   * @param component The component to render.
   * @param name Optional name for the component (used in logs).
   */
  async mount(component: unknown, name = 'component'): Promise<void> {
    // Render the component to HTML via the mount function.
    const html = await this.mountFn?.(component) ?? String(component);
    this.mountedComponents.push({ name, html });

    // Inject into the page. Clear previous content and set the HTML.
    await this.page.goto('about:blank');
    await this.page.evaluate((html) => {
      document.open();
      document.write(html);
      document.close();
    }, html);

    this.logger.debug('Component mounted', { name, htmlLength: html.length });
  }

  /** Sets the mount function used by `mount()`. */
  setMountFn(fn: MountFn): void {
    this.mountFn = fn;
  }

  /** Returns the HTML of all mounted components. */
  getMountedComponents(): Array<{ name: string; html: string }> {
    return [...this.mountedComponents];
  }

  /** Unmounts all components by clearing the page. */
  async unmount(): Promise<void> {
    await this.page.goto('about:blank');
    this.mountedComponents = [];
  }

  /** Takes a screenshot of the mounted component. */
  async screenshot(path?: string) {
    return this.page.screenshot(path ? { path: resolve(path) } : {});
  }
}

/**
 * Component testing harness: manages a browser, mount function, and test
 * contexts for testing UI components in isolation.
 */
export class ComponentTestHarness {
  private logger = new Logger('bashirweb-ct', { level: 'silent' });
  private config: BashirWebConfig | undefined;
  private baseDir: string;
  private browser: BashirBrowser | null = null;
  private mountFn: MountFn | undefined;
  private browserOptions: BrowserFixtureOptions;

  constructor(options: ComponentTestingOptions = {}) {
    this.config = options.config;
    this.baseDir = options.cwd ?? process.cwd();
    this.mountFn = options.mount;
    this.browserOptions = {
      engine: options.engine ?? 'chromium',
    };
  }

  /** Initialises the component testing harness. */
  async init(): Promise<void> {
    const runtime = await resolveTestConfig({
      configFile: this.config ? false : undefined,
      config: this.config,
      cwd: this.baseDir,
    });
    this.config = runtime.config;
    // Pre-create the browser host via the fixture system.
    const fixtures = createBrowserFixtures(this.config, this.browserOptions);
    this.browser = fixtures.browser as BashirBrowser;
  }

  /**
   * Creates a new component test context with a fresh page.
   *
   * @example
   * ```ts
   * await ct.init();
   * const ctx = await ct.newContext();
   * await ctx.mount({ label: 'Click me' }, 'MyButton');
   * await ctx.page.getByRole('button', { name: 'Click me' }).click();
   * ```
   */
  async newContext(): Promise<ComponentTestContext> {
    if (!this.browser) throw new Error('ComponentTestHarness not initialised. Call init() first.');
    const page = await this.browser.newPage();
    const ctx = new ComponentTestContext(page, this.logger, this.mountFn);
    return ctx;
  }

  /** Sets the mount function for rendering components. */
  setMount(fn: MountFn): void {
    this.mountFn = fn;
  }

  /** Cleans up the browser. */
  async dispose(): Promise<void> {
    await disposeBrowserHost();
  }
}

/**
 * Creates and initialises a Component Testing harness.
 *
 * @example
 * ```ts
 * const ct = await createComponentTesting({
 *   mount: (component) => `<button>${component.label}</button>`,
 *   engine: 'chromium',
 * });
 * const ctx = await ct.newContext();
 * await ctx.mount({ label: 'Click me' }, 'MyButton');
 * ```
 */
export async function createComponentTesting(
  options: ComponentTestingOptions = {},
): Promise<ComponentTestHarness> {
  const ct = new ComponentTestHarness(options);
  await ct.init();
  return ct;
}
