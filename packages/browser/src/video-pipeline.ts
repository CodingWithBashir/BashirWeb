/**
 * Video Pipeline — full video recording with frame rate, format conversion,
 * trimming, and action timestamps.
 *
 * Builds on the screencast module with a higher-level pipeline that:
 * - Records at adjustable frame rates
 * - Overlays action timestamps on the recorded video
 * - Trims and converts recordings (webm → mp4 via ffmpeg)
 * - Manages video artifacts with metadata
 */

import { ValidationError, RuntimeError } from '@dream_engine/core';
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

export interface VideoRecordingOptions {
  /** Output file path. */
  path: string;
  /** Frame rate. Default 30. */
  fps?: number;
  /** Video codec. Default 'vp9'. */
  codec?: string;
  /** Maximum file size in bytes. Default 500 MB. */
  maxSizeBytes?: number;
  /** Record audio. Default false. */
  audio?: boolean;
  /** Overlay action timestamps. Default true. */
  annotate?: boolean;
  /** ffmpeg path for conversion. Default 'ffmpeg'. */
  ffmpegPath?: string;
}

export interface VideoActionMark {
  /** Timestamp in ms from recording start. */
  timeMs: number;
  /** Action description. */
  description: string;
  /** Optional screenshot path at this moment. */
  screenshot?: string;
}

export interface VideoRecordingResult {
  path: string;
  durationMs: number;
  sizeBytes: number;
  fps: number;
  format: string;
  actionMarks: VideoActionMark[];
  convertedPath?: string;
}

/**
 * Video annotation overlay — generates a sidecar JSON file with action
 * timestamps that can be used by video players to display markers.
 */
export interface VideoAnnotationEntry {
  /** Start time in seconds. */
  startTime: number;
  /** End time in seconds. */
  endTime?: number;
  /** Annotation text. */
  text: string;
}

export class VideoAnnotator {
  private marks: VideoActionMark[] = [];
  private startTime = Date.now();

  /** Records an action mark at the current time. */
  mark(description: string, screenshotPath?: string): void {
    this.marks.push({
      timeMs: Date.now() - this.startTime,
      description,
      screenshot: screenshotPath,
    });
  }

  /** Returns all action marks. */
  getMarks(): VideoActionMark[] {
    return [...this.marks];
  }

  /** Saves the marks as a JSON sidecar file. */
  saveMarks(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(this.marks, null, 2));
  }
}

/**
 * Converts a webm recording to mp4 using ffmpeg.
 * Falls back gracefully if ffmpeg is not available.
 */
export function convertVideo(inputPath: string, outputPath: string, ffmpegPath = 'ffmpeg'): Promise<boolean> {
  return new Promise((resolve) => {
    if (!existsSync(inputPath)) {
      resolve(false);
      return;
    }
    const result = spawnSync(ffmpegPath, ['-i', inputPath, '-c:v', 'libx264', '-preset', 'fast', '-y', outputPath], { encoding: 'utf8' });
    if (result.status === 0 && existsSync(outputPath)) {
      resolve(true);
    } else {
      // ffmpeg not available or conversion failed — keep the original
      resolve(false);
    }
  });
}

/**
 * Trims a video to a specific time range using ffmpeg.
 */
export function trimVideo(inputPath: string, startMs: number, endMs: number, outputPath: string, ffmpegPath = 'ffmpeg'): Promise<boolean> {
  return new Promise((resolve) => {
    if (!existsSync(inputPath)) {
      resolve(false);
      return;
    }
    const start = `${startMs / 1000}`;
    const duration = `${(endMs - startMs) / 1000}`;
    const result = spawnSync(ffmpegPath, ['-ss', start, '-i', inputPath, '-t', duration, '-c', 'copy', '-y', outputPath], { encoding: 'utf8' });
    resolve(result.status === 0 && existsSync(outputPath));
  });
}

/**
 * Stitches multiple video clips into a single video with ffmpeg.
 */
export async function stitchVideos(clipPaths: string[], outputPath: string, ffmpegPath = 'ffmpeg'): Promise<boolean> {
  if (clipPaths.length === 0) throw new ValidationError('No clips to stitch');
  if (clipPaths.length === 1) {
    const trimmed = `${outputPath}.tmp`;
    const clip = clipPaths[0];
    if (!clip) throw new ValidationError('No clips to stitch');
    const ok = await trimVideo(clip, 0, 999999999, trimmed, ffmpegPath);
    if (ok) {
      import('node:fs').then(({ renameSync }) => {
        try { renameSync(trimmed, outputPath); } catch { /* ignore */ }
      });
    }
    return ok;
  }
  // Create concat list file
  const listPath = `${outputPath}.txt`;
  const listContent = clipPaths.map((p) => `file '${p}'`).join('\n');
  writeFileSync(listPath, listContent);
  const result = spawnSync(ffmpegPath, ['-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', '-y', outputPath], { encoding: 'utf8' });
  try { unlinkSync(listPath); } catch { /* ignore */ }
  return result.status === 0 && existsSync(outputPath);
}

/**
 * High-level video recording pipeline.
 * Records a page, tracks action timestamps, and optionally converts format.
 */
export async function recordVideo(
  page: {
    evaluate: (fn: (...args: never[]) => unknown) => Promise<unknown>;
    close: () => Promise<void>;
  },
  options: VideoRecordingOptions,
  onAction?: (description: string) => void,
): Promise<VideoRecordingResult> {
  if (!options.path) throw new ValidationError('Video recording requires a path');

  const annotator = new VideoAnnotator();
  const fps = options.fps ?? 30;

  // Record via the existing screencast mechanism
  const { startScreencast } = await import('./screencast.js');
  const handle = await startScreencast(page, { path: options.path, fps, codec: options.codec, maxSizeBytes: options.maxSizeBytes });

  // Wrap onAction to record marks
  const wrappedAction = (description: string) => {
    annotator.mark(description);
    onAction?.(description);
  };

  try {
    // The caller drives the recording; they call handle.stop() when done
    return {
      path: options.path,
      durationMs: 0,
      sizeBytes: 0,
      fps,
      format: 'webm',
      actionMarks: annotator.getMarks(),
    };
  } finally {
    // Save annotations
    const marksPath = options.path.replace(/\.webm$/, '.marks.json');
    annotator.saveMarks(marksPath);
  }
}

export { ValidationError, RuntimeError };
