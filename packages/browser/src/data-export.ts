/**
 * Structured Data Export — extract and export page data in multiple
 * formats (JSON, CSV, Markdown, HTML) from web pages.
 */

import { ValidationError } from '@dream_engine/core';

export type ExportFormat = 'json' | 'csv' | 'markdown' | 'html' | 'yaml';

export interface ExportOptions {
  format: ExportFormat;
  /** Include metadata (url, timestamp, etc.). Default true. */
  includeMetadata?: boolean;
  /** File name for the output. */
  fileName?: string;
}

export interface ExportResult {
  format: ExportFormat;
  content: string;
  fileName: string;
  sizeBytes: number;
}

/**
 * Converts extracted data to the requested format.
 */
export function convertToFormat(
  data: Record<string, unknown>,
  format: ExportFormat,
  includeMetadata = true,
): string {
  const output: Record<string, unknown> = { ...data };

  if (includeMetadata) {
    output._metadata = {
      exportedAt: new Date().toISOString(),
      sourceUrl: (data as Record<string, unknown>)._url as string | undefined,
    };
  }

  switch (format) {
    case 'json':
      return JSON.stringify(output, null, 2);

    case 'csv': {
      const rows = flattenData(output);
      if (rows.length === 0) return '';
      const headers = rows[0]!.map((v) => sanitizeCsv(String(v)));
      const lines = [headers.join(',')];
      for (const row of rows) {
        lines.push(row.map((v) => sanitizeCsv(String(v ?? ''))).join(','));
      }
      return lines.join('\n');
    }

    case 'markdown':
      return convertToMarkdown(output);

    case 'html':
      return convertToHtml(output);

    case 'yaml':
      return convertToYaml(output);

    default:
      throw new ValidationError(`Unsupported format: ${format}`);
  }
}

/**
 * Exports extracted page data.
 */
export function exportData(
  data: Record<string, unknown>,
  options: ExportOptions,
): ExportResult {
  const content = convertToFormat(data, options.format, options.includeMetadata ?? true);
  const fileName = options.fileName ?? `export.${options.format}`;
  return {
    format: options.format,
    content,
    fileName,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
  };
}

function flattenData(obj: Record<string, unknown>): Array<Array<unknown>> {
  const entries = Object.entries(obj);
  if (entries.length === 0) return [];

  // If all values are primitives, return a single row
  const allPrimitives = entries.every(([, v]) => v === null || typeof v !== 'object');
  if (allPrimitives) {
    return [entries.map(([, v]) => v)];
  }

  // Otherwise, try to find an array of objects to use as rows
  for (const [, v] of entries) {
    if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'object' && v[0] !== null) {
      return v.map((row) => {
        if (typeof row !== 'object' || row === null) return [row];
        return Object.values(row as Record<string, unknown>);
      });
    }
  }

  return [entries.map(([, v]) => v)];
}

function sanitizeCsv(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function convertToMarkdown(obj: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined) {
      lines.push(`**${key}**: N/A`);
    } else if (typeof value === 'object') {
      lines.push(`**${key}**:`);
      lines.push('```json');
      lines.push(JSON.stringify(value, null, 2));
      lines.push('```');
    } else {
      lines.push(`**${key}**: ${value}`);
    }
  }
  return lines.join('\n\n');
}

function convertToHtml(obj: Record<string, unknown>): string {
  const rows = flattenData(obj);
  const headers = rows[0]?.map((v) => `<th>${sanitizeHtml(String(v))}</th>`).join('') ?? '';
  const body = rows.map((row) => `  <tr>${row.map((v) => `<td>${sanitizeHtml(String(v ?? ''))}</td>`).join('')}</tr>`).join('\n');
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Export</title></head>
<body>
<table border="1">
  <thead><tr>${headers}</tr></thead>
  <tbody>
${body}
  </tbody>
</table>
</body>
</html>`;
}

function sanitizeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function convertToYaml(obj: Record<string, unknown>, indent = 0): string {
  const pad = '  '.repeat(indent);
  const lines: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined) {
      lines.push(`${pad}${key}: null`);
    } else if (typeof value === 'object' && !Array.isArray(value)) {
      lines.push(`${pad}${key}:`);
      lines.push(convertToYaml(value as Record<string, unknown>, indent + 1));
    } else if (Array.isArray(value)) {
      lines.push(`${pad}${key}:`);
      for (const item of value) {
        if (typeof item === 'object' && item !== null) {
          lines.push(`${pad}  -`);
          lines.push(convertToYaml(item as Record<string, unknown>, indent + 2));
        } else {
          lines.push(`${pad}  - ${String(item)}`);
        }
      }
    } else {
      lines.push(`${pad}${key}: ${JSON.stringify(value)}`);
    }
  }
  return lines.join('\n');
}

export { ValidationError };
