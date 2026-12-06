import { RuntimeError, ValidationError } from '@dream_engine/core';
import { ToolRegistry, defineTool, type ToolContext } from '@dream_engine/agent';
import type { BashirPage, BashirContext, BashirBrowser } from '@dream_engine/browser';
import type { BrowserSessionManager } from './browser-operator.js';

/**
 * Tools for the Agent 1 browser operator. Each tool operates on a specific tab
 * (identified by `tabId`) within a session managed by the {@link BrowserSessionManager}.
 * All tools return structured data suitable for the reasoning model to interpret.
 */

/** Context passed to each browser tool handler. */
export interface BrowserToolContext extends ToolContext {
  sessions: BrowserSessionManager;
}

/** Throws if the approval handler denies a consequential action. */
async function assertApproved(
  handler: ((action: string, details: Record<string, unknown>) => Promise<boolean>) | undefined,
  action: string,
  details: Record<string, unknown>,
): Promise<void> {
  if (!handler) return;
  const approved = await handler(action, details);
  if (!approved) {
    throw new RuntimeError(`Action denied by approval handler: ${action}`);
  }
}

/**
 * Creates the browser tool registry for Agent 1. Tools are:
 * browser_navigate, browser_extract, browser_click, browser_fill, browser_type,
 * browser_press, browser_screenshot, browser_tab_new, browser_tab_close,
 * browser_tab_list, browser_tab_select, browser_evaluate, browser_wait,
 * browser_get_text, browser_get_attribute, browser_is_visible.
 */
export interface BrowserToolOptions {
  approvalHandler?: (action: string, details: Record<string, unknown>) => Promise<boolean>;
}

export function createBrowserTools(options: BrowserToolOptions = {}): ToolRegistry {
  const approvalHandler = options.approvalHandler;
  const registry = new ToolRegistry();

  registry.register(
    defineTool({
      name: 'browser_navigate',
      description: 'Navigate a tab to a URL. Returns the page title and final URL.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id (from browser_tab_list or browser_tab_new). Omit for a new tab.' },
          url: { type: 'string', description: 'URL to navigate to.' },
        },
        required: ['url'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
      handler: async (args: { tabId?: string; url: string }, ctx: BrowserToolContext) => {
        await assertApproved(approvalHandler, 'browser_navigate', { url: args.url, tabId: args.tabId });
        const page = args.tabId ? ctx.sessions.getPage(args.tabId) : await ctx.sessions.newTab();
        const result = await page.goto(args.url);
        const title = await page.title().catch(() => '');
        return { data: { tabId: page.id, url: page.url(), title, status: result.status, redirects: result.redirects?.length ?? 0 } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_extract',
      description: 'Extract content from a tab as text or markdown. Returns the extracted document.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          format: { type: 'string', enum: ['text', 'markdown', 'html'], description: 'Extraction format.' },
        },
        required: ['tabId'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { tabId: string; format?: string }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        const format = (args.format ?? 'markdown') as 'text' | 'markdown' | 'html';
        const doc = (await page.extract({ format })) as string | { markdown?: string; text?: string };
        const content = typeof doc === 'string' ? doc : (doc.markdown ?? doc.text ?? JSON.stringify(doc));
        return { data: { tabId: args.tabId, format, content } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_click',
      description: 'Click an element on a page by CSS selector or text.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          target: { type: 'string', description: 'CSS selector or visible text to click.' },
        },
        required: ['tabId', 'target'],
        additionalProperties: false,
      },
      handler: async (args: { tabId: string; target: string }, ctx: BrowserToolContext) => {
        await assertApproved(approvalHandler, 'browser_click', { tabId: args.tabId, target: args.target });
        const page = ctx.sessions.getPage(args.tabId);
        await page.click(args.target);
        return { data: { tabId: args.tabId, clicked: args.target } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_fill',
      description: 'Fill an input field with text.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          selector: { type: 'string', description: 'CSS selector of the input.' },
          value: { type: 'string', description: 'Text to fill.' },
        },
        required: ['tabId', 'selector', 'value'],
        additionalProperties: false,
      },
      handler: async (args: { tabId: string; selector: string; value: string }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        await page.fill(args.selector, args.value);
        return { data: { tabId: args.tabId, selector: args.selector } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_type',
      description: 'Type text into an element (like fill but with key events).',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          selector: { type: 'string', description: 'CSS selector.' },
          text: { type: 'string', description: 'Text to type.' },
        },
        required: ['tabId', 'selector', 'text'],
        additionalProperties: false,
      },
      handler: async (args: { tabId: string; selector: string; text: string }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        await page.type(args.selector, args.text);
        return { data: { tabId: args.tabId, selector: args.selector } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_press',
      description: 'Press a key (e.g. Enter, Escape, Tab).',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          key: { type: 'string', description: 'Key name (Enter, Escape, Tab, ArrowDown, etc.).' },
        },
        required: ['tabId', 'key'],
        additionalProperties: false,
      },
      handler: async (args: { tabId: string; key: string }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        await page.press(args.key);
        return { data: { tabId: args.tabId, key: args.key } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_screenshot',
      description: 'Capture a screenshot of a tab. Returns the screenshot path and visible elements.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          interactiveOnly: { type: 'boolean', description: 'Only annotate interactive elements.' },
        },
        required: ['tabId'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { tabId: string; interactiveOnly?: boolean }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        const result = await page.screenshot({ fullPage: false });
        const elements = await page.visual.getVisibleElements({ interactiveOnly: args.interactiveOnly ?? false, limit: 30 }).catch(() => []);
        return { data: { tabId: args.tabId, screenshotPath: result.path, width: result.width, height: result.height, elements } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_tab_new',
      description: 'Open a new tab. Returns the new tab id.',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Optional URL to open in the new tab.' } },
        required: [],
        additionalProperties: false,
      },
      handler: async (args: { url?: string }, ctx: BrowserToolContext) => {
        const page = await ctx.sessions.newTab();
        if (args.url) await page.goto(args.url).catch(() => undefined);
        return { data: { tabId: page.id, url: page.url() } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_tab_close',
      description: 'Close a tab.',
      inputSchema: {
        type: 'object',
        properties: { tabId: { type: 'string', description: 'Tab id to close.' } },
        required: ['tabId'],
        additionalProperties: false,
      },
      handler: async (args: { tabId: string }, ctx: BrowserToolContext) => {
        ctx.sessions.closeTab(args.tabId);
        return { data: { tabId: args.tabId, closed: true } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_tab_list',
      description: 'List all open tabs with their ids, URLs and titles.',
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      annotations: { readOnlyHint: true },
      handler: async (_args: Record<string, never>, ctx: BrowserToolContext) => {
        const tabs = ctx.sessions.listTabs();
        return { data: { tabs } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_tab_select',
      description: 'Switch to a tab (bring it to front).',
      inputSchema: {
        type: 'object',
        properties: { tabId: { type: 'string', description: 'Tab id to select.' } },
        required: ['tabId'],
        additionalProperties: false,
      },
      handler: async (args: { tabId: string }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        await page.bringToFront();
        return { data: { tabId: args.tabId, selected: true } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_evaluate',
      description: 'Evaluate a JavaScript function in the page context.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          expression: { type: 'string', description: 'JS expression or function body to evaluate.' },
        },
        required: ['tabId', 'expression'],
        additionalProperties: false,
      },
      handler: async (args: { tabId: string; expression: string }, ctx: BrowserToolContext) => {
        await assertApproved(approvalHandler, 'browser_evaluate', { tabId: args.tabId, expression: args.expression });
        const page = ctx.sessions.getPage(args.tabId);
        const result = await page.evaluate((expr: string) => {
          // eslint-disable-next-line no-new-func
          return Function(`"use strict"; return (${expr})`)();
        }, args.expression);
        return { data: { tabId: args.tabId, result } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_wait',
      description: 'Wait for a specified time (ms) or for a selector to appear.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          selector: { type: 'string', description: 'Optional CSS selector to wait for.' },
          ms: { type: 'number', description: 'Milliseconds to wait (used if no selector).' },
        },
        required: ['tabId'],
        additionalProperties: false,
      },
      handler: async (args: { tabId: string; selector?: string; ms?: number }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        if (args.selector) {
          // Wait for the page to be ready, then poll for the selector via evaluate.
          await page.waitForLoadState('domcontentloaded', { timeout: 15000 });
          const start = Date.now();
          while (Date.now() - start < 15000) {
            const found = await page.evaluate((sel: string) => !!document.querySelector(sel), args.selector).catch(() => false);
            if (found) break;
            await new Promise((r) => setTimeout(r, 200));
          }
        } else if (args.ms) {
          await new Promise((r) => setTimeout(r, Math.min(args.ms ?? 0, 10000)));
        }
        return { data: { tabId: args.tabId, waited: args.selector ?? args.ms ?? 0 } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_get_text',
      description: 'Get the text content of a page or a specific element.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          selector: { type: 'string', description: 'Optional CSS selector. Omit for full page text.' },
        },
        required: ['tabId'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { tabId: string; selector?: string }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        const text = args.selector ? await page.textContent(args.selector) : await page.content();
        return { data: { tabId: args.tabId, text } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_get_attribute',
      description: 'Get an attribute value from an element.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          selector: { type: 'string', description: 'CSS selector.' },
          name: { type: 'string', description: 'Attribute name.' },
        },
        required: ['tabId', 'selector', 'name'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { tabId: string; selector: string; name: string }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        const value = await page.getAttribute(args.selector, args.name);
        return { data: { tabId: args.tabId, value } };
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'browser_is_visible',
      description: 'Check whether an element is visible on the page.',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab id.' },
          selector: { type: 'string', description: 'CSS selector.' },
        },
        required: ['tabId', 'selector'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      handler: async (args: { tabId: string; selector: string }, ctx: BrowserToolContext) => {
        const page = ctx.sessions.getPage(args.tabId);
        const visible = await page.isVisible(args.selector);
        return { data: { tabId: args.tabId, visible } };
      },
    }),
  );

  return registry;
}

export { RuntimeError, ValidationError };
export type { BashirPage, BashirContext, BashirBrowser };
