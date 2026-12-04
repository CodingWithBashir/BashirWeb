/**
 * `terminal` reporter: a richer terminal summary with a status line and
 * grouped failure details.
 */
import type { RunSummary, TestResult } from '../types.js';
import type { Reporter } from './index.js';

const COLORS = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

function color(enabled: boolean, c: keyof typeof COLORS, text: string): string {
  if (!enabled) return text;
  return `${COLORS[c]}${text}${COLORS.reset}`;
}

export class TerminalReporter implements Reporter {
  private enabled = process.stdout.isTTY === true;
  private failures: TestResult[] = [];

  onTestEnd(result: TestResult): void {
    const label =
      result.status === 'passed'
        ? color(this.enabled, 'green', '✓')
        : result.status === 'failed'
          ? color(this.enabled, 'red', '✗')
          : result.status === 'timedOut'
            ? color(this.enabled, 'yellow', '⏱')
            : color(this.enabled, 'gray', '→');
    console.log(`${label} ${result.project} › ${result.title} ${color(this.enabled, 'gray', `(${result.duration}ms)`)}`);
    if (result.status === 'failed' || result.status === 'timedOut') this.failures.push(result);
  }

  onSummary(summary: RunSummary): void {
    console.log('');
    if (this.failures.length > 0) {
      console.log(color(this.enabled, 'red', 'Failures:'));
      for (const f of this.failures) {
        console.log(`  ${color(this.enabled, 'red', '✗')} ${f.title}`);
        console.log(color(this.enabled, 'gray', `    ${f.error?.message ?? ''}`));
      }
      console.log('');
    }
    const line = `${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped, ${summary.timedOut} timed out, ${summary.flaky} flaky`;
    const colorized = summary.failed > 0 ? color(this.enabled, 'red', line) : color(this.enabled, 'green', line);
    console.log(`${colorized} (${summary.duration}ms)`);
  }
}
