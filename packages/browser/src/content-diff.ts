/**
 * Content Diffing — compare the text/HTML content of pages across
 * navigations, versions, or environments to detect changes.
 */

import { ValidationError } from '@dream_engine/core';

export interface ContentDiffResult {
  /** Whether the content changed. */
  changed: boolean;
  /** Percentage of content that changed (0–100). */
  changePercentage: number;
  /** Added lines. */
  added: string[];
  /** Removed lines. */
  removed: string[];
  /** Unchanged lines. */
  unchanged: string[];
  /** Summary. */
  summary: string;
  /** Diff hunks. */
  hunks: DiffHunk[];
}

export interface DiffHunk {
  type: 'added' | 'removed' | 'unchanged' | 'modified';
  startLine: number;
  endLine: number;
  content: string;
}

/**
 * Compares two text contents and returns a diff.
 */
export function diffContent(oldContent: string, newContent: string): ContentDiffResult {
  if (oldContent === newContent) {
    return {
      changed: false,
      changePercentage: 0,
      added: [],
      removed: [],
      unchanged: splitLines(oldContent),
      summary: 'Content is identical — no changes detected.',
      hunks: [],
    };
  }

  const oldLines = splitLines(oldContent);
  const newLines = splitLines(newContent);

  const { added, removed, unchanged, hunks } = computeDiff(oldLines, newLines);

  const totalLines = Math.max(oldLines.length, newLines.length);
  const changedLines = added.length + removed.length;
  const changePercentage = totalLines > 0 ? (changedLines / totalLines) * 100 : 0;

  const summaryParts: string[] = [];
  if (added.length > 0) summaryParts.push(`+${added.length} added`);
  if (removed.length > 0) summaryParts.push(`-${removed.length} removed`);
  if (unchanged.length > 0) summaryParts.push(`${unchanged.length} unchanged`);
  const summary = summaryParts.length > 0
    ? `Content changed: ${summaryParts.join(', ')} (${Math.round(changePercentage * 10) / 10}% of lines)`
    : 'No significant changes detected.';

  return {
    changed: added.length > 0 || removed.length > 0,
    changePercentage: Math.round(changePercentage * 10) / 10,
    added,
    removed,
    unchanged,
    summary,
    hunks,
  };
}

/**
 * Compares two HTML documents by normalizing them first.
 */
export function diffHtml(oldHtml: string, newHtml: string): ContentDiffResult {
  const normalize = (html: string) => {
    // Remove script/style tags and whitespace
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\s+/g, ' ')
      .replace(/>\s+</g, '><')
      .trim();
  };

  return diffContent(normalize(oldHtml), normalize(newHtml));
}

function splitLines(content: string): string[] {
  return content.split('\n').filter((l) => l.trim().length > 0);
}

/**
 * Simple line-based diff using LCS.
 */
function computeDiff(
  oldLines: string[],
  newLines: string[],
): { added: string[]; removed: string[]; unchanged: string[]; hunks: DiffHunk[] } {
  const m = oldLines.length;
  const n = newLines.length;

  // Build LCS table
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    const rowI = dp[i] as number[];
    const rowI1 = dp[i + 1] as number[];
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        rowI[j] = (rowI1[j + 1] ?? 0) + 1;
      } else {
        rowI[j] = Math.max(rowI1[j] ?? 0, rowI[j + 1] ?? 0);
      }
    }
  }

  const added: string[] = [];
  const removed: string[] = [];
  const unchanged: string[] = [];
  const hunks: DiffHunk[] = [];

  let i = 0, j = 0;
  let hunkStart = 0;
  let hunkType: DiffHunk['type'] = 'unchanged';

  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      unchanged.push(oldLines[i]!);
      hunks.push({ type: 'unchanged', startLine: i + 1, endLine: i + 1, content: oldLines[i]! });
      i++; j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      removed.push(oldLines[i]!);
      hunks.push({ type: 'removed', startLine: i + 1, endLine: i + 1, content: oldLines[i]! });
      i++;
    } else {
      added.push(newLines[j]!);
      hunks.push({ type: 'added', startLine: j + 1, endLine: j + 1, content: newLines[j]! });
      j++;
    }
  }

  while (i < m) {
    removed.push(oldLines[i]!);
    hunks.push({ type: 'removed', startLine: i + 1, endLine: i + 1, content: oldLines[i]! });
    i++;
  }
  while (j < n) {
    added.push(newLines[j]!);
    hunks.push({ type: 'added', startLine: j + 1, endLine: j + 1, content: newLines[j]! });
    j++;
  }

  return { added, removed, unchanged, hunks };
}

export { ValidationError };
