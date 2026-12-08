/**
 * Type definitions for the optional tesseract.js peer dependency.
 */

export interface TesseractWord {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface TesseractRecognizeResult {
  data: {
    text: string;
    confidence: number;
    words: TesseractWord[];
  };
}

export interface TesseractWorker {
  recognize(src: string | Buffer): Promise<TesseractRecognizeResult>;
  terminate(): Promise<void>;
}

export type TesseractWorkerFactory = (lang: string) => Promise<TesseractWorker>;
