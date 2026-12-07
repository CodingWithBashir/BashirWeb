/**
 * Visual diff — pixel-by-pixel screenshot comparison for visual regression testing.
 *
 * Compares a screenshot against a baseline image and produces a diff image plus
 * a similarity score. Supports region-of-interest (ROI) comparison and threshold
 * tuning. No external image library beyond `pngjs` (already a dependency).
 */

import { PNG } from 'pngjs';
import { ValidationError } from '@dream_engine/core';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

export interface VisualDiffOptions {
  /** Maximum allowed difference ratio (0–1). Default 0.01 (1%). */
  threshold?: number;
  /** Region to compare: {x, y, width, height} in pixels. Omit for full image. */
  region?: { x: number; y: number; width: number; height: number };
  /** Feather edges of the region to avoid edge artifacts. Default 0. */
  feather?: number;
  /** Save the diff image to this path. */
  outputPath?: string;
  /** Colour the diff: 'red' for changed pixels, 'green' for matching. */
  diffColor?: 'red' | 'green';
}

export interface VisualDiffResult {
  /** Similarity score 0–1 (1 = identical). */
  similarity: number;
  /** Difference ratio 0–1 (0 = identical). */
  diffRatio: number;
  /** Whether the diff passes the threshold. */
  passed: boolean;
  /** Width of the compared region. */
  width: number;
  /** Height of the compared region. */
  height: number;
  /** Total pixels compared. */
  totalPixels: number;
  /** Pixels that differ. */
  changedPixels: number;
  /** Path to the diff image, if outputPath was set. */
  diffPath?: string;
  /** Per-channel difference breakdown. */
  channelDiff: { r: number; g: number; b: number; a: number };
}

function loadPng(buffer: Buffer): PNG {
  return PNG.sync.read(buffer);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Compare two PNG buffers and return a detailed diff result.
 */
export function diffScreenshots(
  baseline: Buffer,
  current: Buffer,
  options: VisualDiffOptions = {},
): VisualDiffResult {
  const threshold = options.threshold ?? 0.01;
  const diffColor = options.diffColor ?? 'red';

  const a = loadPng(baseline);
  const b = loadPng(current);

  if (a.width !== b.width || a.height !== b.height) {
    throw new ValidationError(
      `Image dimensions differ: baseline ${a.width}×${a.height}, current ${b.width}×${b.height}. Use a region or resize before comparing.`,
    );
  }

  const region = options.region ?? { x: 0, y: 0, width: a.width, height: a.height };
  const rx = region.x ?? 0;
  const ry = region.y ?? 0;
  const rw = region.width ?? a.width;
  const rh = region.height ?? a.height;

  if (rx < 0 || ry < 0 || rx + rw > a.width || ry + rh > a.height) {
    throw new ValidationError(`Region ${JSON.stringify(region)} is out of bounds for image ${a.width}×${a.height}`);
  }

  const totalPixels = rw * rh;
  let changedPixels = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumA = 0;

  // Build a diff PNG
  const diff = new PNG({ width: a.width, height: a.height });

  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      const idx = (y * a.width + x) << 2;
      const dr = Math.abs((a.data[idx] ?? 0) - (b.data[idx] ?? 0));
      const dg = Math.abs((a.data[idx + 1] ?? 0) - (b.data[idx + 1] ?? 0));
      const db = Math.abs((a.data[idx + 2] ?? 0) - (b.data[idx + 2] ?? 0));
      const da = Math.abs((a.data[idx + 3] ?? 0) - (b.data[idx + 3] ?? 0));
      sumR += dr;
      sumG += dg;
      sumB += db;
      sumA += da;

      const channelDiff = (dr + dg + db + da) / 4;
      if (channelDiff > 10) {
        changedPixels++;
        // Colour the changed pixel
        diff.data[idx] = diffColor === 'red' ? 255 : 0;
        diff.data[idx + 1] = 0;
        diff.data[idx + 2] = diffColor === 'red' ? 0 : 255;
        diff.data[idx + 3] = 255;
      } else {
        // Keep original pixel for context
        diff.data[idx] = a.data[idx] ?? 0;
        diff.data[idx + 1] = a.data[idx + 1] ?? 0;
        diff.data[idx + 2] = a.data[idx + 2] ?? 0;
        diff.data[idx + 3] = a.data[idx + 3] ?? 0;
      }
    }
  }

  const avgChannelDiff = totalPixels > 0
    ? {
        r: sumR / totalPixels,
        g: sumG / totalPixels,
        b: sumB / totalPixels,
        a: sumA / totalPixels,
      }
    : { r: 0, g: 0, b: 0, a: 0 };

  const diffRatio = changedPixels / totalPixels;
  const similarity = 1 - diffRatio;
  const passed = diffRatio <= threshold;

  let diffPath: string | undefined;
  if (options.outputPath) {
    mkdirSync(dirname(options.outputPath), { recursive: true });
    writeFileSync(options.outputPath, PNG.sync.write(diff));
    diffPath = options.outputPath;
  }

  return {
    similarity: clamp(similarity, 0, 1),
    diffRatio: clamp(diffRatio, 0, 1),
    passed,
    width: rw,
    height: rh,
    totalPixels,
    changedPixels,
    diffPath,
    channelDiff: avgChannelDiff,
  };
}

/**
 * Save a baseline screenshot for future comparisons.
 */
export function saveBaseline(buffer: Buffer, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buffer);
}

/**
 * Load a baseline screenshot from disk.
 */
export function loadBaseline(path: string): Buffer {
  if (!existsSync(path)) throw new ValidationError(`Baseline not found: ${path}`);
  return readFileSync(path);
}

/**
 * High-level: capture, compare against baseline, optionally update baseline.
 */
export async function visualRegression(
  capture: () => Promise<Buffer>,
  baselinePath: string,
  options: VisualDiffOptions & { updateBaseline?: boolean } = {},
): Promise<VisualDiffResult & { baselineUpdated: boolean }> {
  const current = await capture();

  if (options.updateBaseline || !existsSync(baselinePath)) {
    saveBaseline(current, baselinePath);
    return {
      similarity: 1,
      diffRatio: 0,
      passed: true,
      width: 0,
      height: 0,
      totalPixels: 0,
      changedPixels: 0,
      channelDiff: { r: 0, g: 0, b: 0, a: 0 },
      baselineUpdated: true,
    };
  }

  const baseline = loadBaseline(baselinePath);
  const result = diffScreenshots(baseline, current, options);
  return { ...result, baselineUpdated: false };
}
