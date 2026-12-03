/**
 * `json` reporter: writes a machine-readable JSON report to the output directory.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RunSummary, TestResult } from '../types.js';
import type { Reporter } from './index.js';

export class JsonReporter implements Reporter {
  onTestEnd(): void {
    // Results are accumulated through the summary.
  }

  onSummary(summary: RunSummary, ctx: { outputDir: string }): void {
    const report = {
      schemaVersion: 1,
      summary: {
        total: summary.total,
        passed: summary.passed,
        failed: summary.failed,
        skipped: summary.skipped,
        flaky: summary.flaky,
        timedOut: summary.timedOut,
        duration: summary.duration,
        exitCode: summary.exitCode,
      },
      results: summary.results.map((r: TestResult) => ({
        id: r.id,
        title: r.title,
        file: r.file,
        project: r.project,
        tags: r.tags,
        status: r.status,
        duration: r.duration,
        retries: r.retries,
        error: r.error,
        steps: r.steps,
        attachments: r.attachments,
        annotations: r.annotations,
      })),
    };
    const path = resolve(ctx.outputDir, 'report.json');
    writeFileSync(path, JSON.stringify(report, null, 2));
  }
}
