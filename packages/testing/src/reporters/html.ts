/**
 * `html` reporter: writes a self-contained HTML report to the output directory.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RunSummary } from '../types.js';
import type { Reporter } from './index.js';

export class HtmlReporter implements Reporter {
  onSummary(summary: RunSummary, ctx: { outputDir: string }): void {
    mkdirSync(ctx.outputDir, { recursive: true });
    const path = resolve(ctx.outputDir, 'report.html');
    const rows = summary.results
      .map((r) => {
        const status = r.status;
        const badge =
          status === 'passed' ? '#16a34a' : status === 'failed' ? '#dc2626' : status === 'timedOut' ? '#d97706' : '#6b7280';
        const error = r.error
          ? `<pre class="error">${escapeHtml(r.error.message)}${r.error.stack ? `\n\n${escapeHtml(r.error.stack)}` : ''}</pre>`
          : '';
        return `    <tr class="${status}">
      <td><span class="badge" style="background:${badge}">${status}</span></td>
      <td>${escapeHtml(r.project)}</td>
      <td class="title">${escapeHtml(r.title)}</td>
      <td>${r.duration}ms</td>
      <td>${r.retries}</td>
    </tr>${error ? `    <tr><td colspan="5">${error}</td></tr>` : ''}`;
      })
      .join('\n');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>BashirWeb Test Report</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; color: #111; }
  h1 { font-size: 1.4rem; }
  .summary { margin: 1rem 0; font-size: 1.1rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 0.4rem 0.6rem; border-bottom: 1px solid #e5e7eb; }
  th { background: #f9fafb; }
  .badge { color: #fff; padding: 0.1rem 0.5rem; border-radius: 999px; font-size: 0.75rem; text-transform: uppercase; }
  tr.failed .title, tr.timedOut .title { color: #b91c1c; }
  pre.error { background: #fef2f2; border: 1px solid #fecaca; padding: 0.6rem; white-space: pre-wrap; font-size: 0.8rem; }
</style>
</head>
<body>
<h1>BashirWeb Test Report</h1>
<div class="summary">
  ${summary.passed} passed · ${summary.failed} failed · ${summary.skipped} skipped · ${summary.timedOut} timed out · ${summary.flaky} flaky · ${summary.duration}ms
</div>
<table>
  <thead>
    <tr><th>Status</th><th>Project</th><th>Test</th><th>Duration</th><th>Retries</th></tr>
  </thead>
  <tbody>
${rows}
  </tbody>
</table>
</body>
</html>
`;
    writeFileSync(path, html);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
