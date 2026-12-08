/**
 * Video Annotation & Highlighting — add timestamps, notes, and highlights
 * to recorded videos. Supports marking important moments and generating
 * clip summaries.
 */

import { ValidationError } from '@dream_engine/core';

export interface VideoAnnotation {
  id: string;
  /** Video file the annotation belongs to. */
  videoFile: string;
  /** Start timestamp in seconds. */
  startTime: number;
  /** End timestamp in seconds. */
  endTime?: number;
  /** Annotation type. */
  type: 'marker' | 'highlight' | 'note' | 'clip' | 'bug' | 'step';
  /** Annotation text/description. */
  text: string;
  /** Optional category. */
  category?: string;
  /** Optional screenshot path. */
  screenshot?: string;
  createdAt: string;
}

export interface VideoAnnotationSet {
  videoFile: string;
  annotations: VideoAnnotation[];
}

export interface AnnotationSummary {
  videoFile: string;
  totalAnnotations: number;
  markers: number;
  highlights: number;
  notes: number;
  clips: number;
  bugs: number;
  steps: number;
  /** Highlighted segments as [start, end] pairs. */
  highlightedSegments: Array<[number, number]>;
}

/**
 * Creates a new annotation.
 */
export function createAnnotation(
  videoFile: string,
  type: VideoAnnotation['type'],
  text: string,
  startTime: number,
  endTime?: number,
  options: { category?: string; screenshot?: string } = {},
): VideoAnnotation {
  if (startTime < 0) throw new ValidationError('startTime must be >= 0');
  if (endTime !== undefined && endTime <= startTime) {
    throw new ValidationError('endTime must be greater than startTime');
  }

  return {
    id: `anno-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    videoFile,
    startTime,
    endTime,
    type,
    text,
    category: options.category,
    screenshot: options.screenshot,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Builds a summary of all annotations for a video.
 */
export function summarizeAnnotations(annotations: VideoAnnotation[], videoFile: string): AnnotationSummary {
  const summary: AnnotationSummary = {
    videoFile,
    totalAnnotations: annotations.length,
    markers: 0,
    highlights: 0,
    notes: 0,
    clips: 0,
    bugs: 0,
    steps: 0,
    highlightedSegments: [],
  };

  for (const a of annotations) {
    if (a.type === 'marker') summary.markers++;
    else if (a.type === 'highlight') summary.highlights++;
    else if (a.type === 'note') summary.notes++;
    else if (a.type === 'clip') summary.clips++;
    else if (a.type === 'bug') summary.bugs++;
    else if (a.type === 'step') summary.steps++;
    if (a.type === 'highlight' && a.endTime !== undefined) {
      summary.highlightedSegments.push([a.startTime, a.endTime]);
    }
  }

  return summary;
}

/**
 * Merges overlapping highlight segments.
 */
export function mergeHighlightSegments(segments: Array<[number, number]>): Array<[number, number]> {
  if (segments.length === 0) return [];
  const sorted = [...segments].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [sorted[0]!.slice() as [number, number]];

  for (let i = 1; i < sorted.length; i++) {
    const last = merged[merged.length - 1]!;
    const current = sorted[i]!;
    if (current[0] <= last[1]) {
      last[1] = Math.max(last[1], current[1]);
    } else {
      merged.push(current.slice() as [number, number]);
    }
  }

  return merged;
}

/**
 * Generates a text summary of a video based on annotations.
 */
export function generateVideoSummary(annotations: VideoAnnotation[], videoFile: string): string {
  const summary = summarizeAnnotations(annotations, videoFile);
  const lines: string[] = [`Video: ${videoFile}`, `Total annotations: ${summary.totalAnnotations}`, ''];

  if (summary.steps > 0) {
    lines.push('## Steps');
    for (const a of annotations.filter((a) => a.type === 'step')) {
      lines.push(`  [${formatTime(a.startTime)}] ${a.text}`);
    }
    lines.push('');
  }

  if (summary.bugs > 0) {
    lines.push('## Bugs Found');
    for (const a of annotations.filter((a) => a.type === 'bug')) {
      lines.push(`  [${formatTime(a.startTime)}] ${a.text}`);
    }
    lines.push('');
  }

  if (summary.highlights > 0) {
    lines.push('## Highlights');
    const merged = mergeHighlightSegments(summary.highlightedSegments);
    for (const [start, end] of merged) {
      lines.push(`  [${formatTime(start)} – ${formatTime(end)}] Highlighted segment`);
    }
    lines.push('');
  }

  if (summary.notes > 0) {
    lines.push('## Notes');
    for (const a of annotations.filter((a) => a.type === 'note')) {
      lines.push(`  [${formatTime(a.startTime)}] ${a.text}`);
    }
  }

  return lines.join('\n');
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export { ValidationError };
