/**
 * OCR & Image Text Extraction — extracts text from screenshots and images
 * using Tesseract.js (pure JS OCR engine).
 */

import { ValidationError } from '@dream_engine/core';
import type { TesseractWorkerFactory } from './ocr-types.js';

export interface OcrOptions {
  /** Language for OCR. Default 'eng'. */
  language?: string;
  /** Confidence threshold. Default 30. */
  confidenceThreshold?: number;
}

export interface OcrResult {
  /** Extracted text. */
  text: string;
  /** Words with bounding boxes and confidence. */
  words: OcrWord[];
  /** Average confidence (0–100). */
  confidence: number;
}

export interface OcrWord {
  text: string;
  confidence: number;
  boundingBox: { x: number; y: number; width: number; height: number };
}

/**
 * Extracts text from an image using OCR.
 * Uses Tesseract.js loaded dynamically.
 */
export async function extractTextFromImage(
  imageSource: string | Buffer,
  options: OcrOptions = {},
): Promise<OcrResult> {
  const language = options.language ?? 'eng';
  const confidenceThreshold = options.confidenceThreshold ?? 30;

  // Dynamically import Tesseract.js (optional peer dependency)
  let createWorker: TesseractWorkerFactory | null = null;
  try {
    const moduleName = 'tesseract.js';
    const mod: { createWorker: TesseractWorkerFactory } = await import(/* @vite-ignore */ moduleName);
    createWorker = mod.createWorker;
  } catch {
    throw new ValidationError('tesseract.js is not installed. Run: npm install tesseract.js');
  }
  if (!createWorker) throw new ValidationError('tesseract.js is not installed. Run: npm install tesseract.js');
  const worker = await createWorker(language);

  try {
    const { data } = await worker.recognize(imageSource);

    const rawWords = (data.words ?? []) as Array<{ text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }>;
    const words: OcrWord[] = rawWords
      .filter((w) => w.confidence >= confidenceThreshold)
      .map((w) => ({
        text: w.text,
        confidence: Math.round(w.confidence * 10) / 10,
        boundingBox: {
          x: Math.round(w.bbox.x0),
          y: Math.round(w.bbox.y0),
          width: Math.round(w.bbox.x1 - w.bbox.x0),
          height: Math.round(w.bbox.y1 - w.bbox.y0),
        },
      }));

    return {
      text: data.text.trim(),
      words,
      confidence: Math.round((data.confidence ?? 0) * 10) / 10,
    };
  } finally {
    await worker.terminate();
  }
}

/**
 * Extracts text from a page screenshot.
 */
export async function extractTextFromScreenshot(
  screenshotPath: string,
  options: OcrOptions = {},
): Promise<OcrResult> {
  if (!screenshotPath) throw new ValidationError('Screenshot path is required');
  const { readFileSync } = await import('node:fs');
  const image = readFileSync(screenshotPath);
  return extractTextFromImage(image, options);
}

/**
 * Compares extracted text against expected text (fuzzy match).
 */
export function matchText(
  extracted: string,
  expected: string,
  threshold = 0.8,
): { matched: boolean; score: number } {
  const extract = extracted.toLowerCase().replace(/\s+/g, ' ').trim();
  const expect = expected.toLowerCase().replace(/\s+/g, ' ').trim();

  if (extract === expect) return { matched: true, score: 1 };

  // Simple word overlap score
  const extractWords = new Set(extract.split(' ').filter(Boolean));
  const expectWords = new Set(expect.split(' ').filter(Boolean));

  const intersection = [...extractWords].filter((w) => expectWords.has(w)).length;
  const union = new Set([...extractWords, ...expectWords]).size;
  const score = union > 0 ? intersection / union : 0;

  return { matched: score >= threshold, score: Math.round(score * 100) / 100 };
}

export { ValidationError };
