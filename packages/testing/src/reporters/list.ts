/**
 * `list` reporter: one line per test as it completes.
 */
import type { RunSummary, TestResult } from '../types.js';
import type { Reporter } from './index.js';

export class ListReporter implements Reporter {
  onTestEnd(result: TestResult): void {
    const mark =
      result.status === 'passed' ? '✓' : result.status === 'failed' ? '✗' : result.status === 'timedOut' ? '⏱' : '→';
    const suffix = result.retries > 0 ? ` (+${result.retries} retry)` : '';
    const line = `  ${mark} ${result.project} › ${result.title}${suffix}`;
    console.log(line);
    if (result.status === 'failed') {
      console.log(`      ${result.error?.message ?? 'failed'}`);
    }
  }

  onSummary(summary: RunSummary): void {
    console.log('');
    const total = summary.passed + summary.failed + summary.skipped + summary.timedOut + summary.flaky;
    console.log(`  ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped (${summary.duration}ms, ${total} total)`);
  }
}
