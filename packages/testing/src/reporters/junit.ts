/**
 * `junit` reporter: writes a JUnit XML report to the output directory.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RunSummary } from '../types.js';
import type { Reporter } from './index.js';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export class JUnitReporter implements Reporter {
  onSummary(summary: RunSummary, ctx: { outputDir: string }): void {
    const suites = new Map<string, ReturnType<typeof makeSuite>>();
    for (const r of summary.results) {
      const key = `${r.project}::${r.file}`;
      let suite = suites.get(key);
      if (!suite) {
        suite = makeSuite(r.project, r.file);
        suites.set(key, suite);
      }
      suite.tests.push(r);
    }
    const parts: string[] = [];
    parts.push('<?xml version="1.0" encoding="UTF-8"?>');
    parts.push(`<testsuites name="bashirweb" tests="${summary.total}" failures="${summary.failed}" time="${(summary.duration / 1000).toFixed(3)}">`);
    for (const suite of suites.values()) {
      const failures = suite.tests.filter((t) => t.status === 'failed' || t.status === 'timedOut').length;
      const time = suite.tests.reduce((sum, t) => sum + t.duration, 0) / 1000;
      parts.push(
        `  <testsuite name="${escapeXml(suite.name)}" tests="${suite.tests.length}" failures="${failures}" time="${time.toFixed(3)}">`,
      );
      for (const test of suite.tests) {
        const failure = test.error ? `      <failure message="${escapeXml(test.error.message)}">${escapeXml(test.error.stack ?? test.error.message)}</failure>\n` : '';
        parts.push(
          `    <testcase classname="${escapeXml(test.project)}" name="${escapeXml(test.title)}" time="${(test.duration / 1000).toFixed(3)}">\n${failure}    </testcase>`,
        );
      }
      parts.push('  </testsuite>');
    }
    parts.push('</testsuites>');
    const path = resolve(ctx.outputDir, 'report.xml');
    writeFileSync(path, parts.join('\n') + '\n');
  }
}

function makeSuite(project: string, file: string) {
  return { name: `${project} (${file})`, tests: [] as RunSummary['results'] };
}
