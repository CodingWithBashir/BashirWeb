/**
 * `dot` reporter: a compact one-character-per-test progress stream.
 */
import type { RunSummary, TestResult } from '../types.js';
import type { Reporter } from './index.js';

export class DotReporter implements Reporter {
  private line = '';

  onTestEnd(result: TestResult): void {
    const ch =
      result.status === 'passed'
        ? '.'
        : result.status === 'failed'
          ? 'x'
          : result.status === 'timedOut'
            ? 'T'
            : '-';
    this.line += ch;
    if (this.line.length >= 60) {
      console.log(this.line);
      this.line = '';
    }
  }

  onSummary(summary: RunSummary): void {
    if (this.line) {
      console.log(this.line);
    }
    console.log(`\n  ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped (${summary.duration}ms)`);
  }
}
