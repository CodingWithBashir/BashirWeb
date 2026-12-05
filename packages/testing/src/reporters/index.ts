/**
 * Reporter factory and the common reporter interface.
 */
import { mkdirSync } from 'node:fs';
import type { EventBus, Logger } from '@dream_engine/core';
import type { RunSummary, TestConfig, TestResult } from '../types.js';
import { ListReporter } from './list.js';
import { DotReporter } from './dot.js';
import { JsonReporter } from './json.js';
import { HtmlReporter } from './html.js';
import { JUnitReporter } from './junit.js';
import { TerminalReporter } from './terminal.js';

export interface ReporterContext {
  outputDir: string;
  baseDir: string;
  test: TestConfig;
  logger: Logger;
  events: EventBus;
}

export interface Reporter {
  onTestStart?(
    test: { id: string; title: string; file: string; project: string; tags: string[] },
    ctx: { project: string; file: string; outputDir: string },
  ): void;
  onTestEnd?(result: TestResult, ctx: { project: string; file: string; outputDir: string }): void;
  onSummary?(summary: RunSummary, ctx: ReporterContext): Promise<void> | void;
}

const NAMES = new Set(['list', 'dot', 'json', 'html', 'junit', 'terminal']);

/** Creates the configured reporters (single name or array). */
export function createReporters(spec: string | string[], ctx: ReporterContext): Reporter[] {
  const names = Array.isArray(spec) ? spec : [spec];
  const reporters: Reporter[] = [];
  for (const name of names) {
    if (!NAMES.has(name)) {
      ctx.logger.warn(`Unknown reporter "${name}", falling back to "list"`);
      reporters.push(new ListReporter());
      continue;
    }
    mkdirSync(ctx.outputDir, { recursive: true });
    switch (name) {
      case 'list':
        reporters.push(new ListReporter());
        break;
      case 'dot':
        reporters.push(new DotReporter());
        break;
      case 'json':
        reporters.push(new JsonReporter());
        break;
      case 'html':
        reporters.push(new HtmlReporter());
        break;
      case 'junit':
        reporters.push(new JUnitReporter());
        break;
      case 'terminal':
        reporters.push(new TerminalReporter());
        break;
    }
  }
  return reporters;
}

export { ListReporter, DotReporter, JsonReporter, HtmlReporter, JUnitReporter, TerminalReporter };
