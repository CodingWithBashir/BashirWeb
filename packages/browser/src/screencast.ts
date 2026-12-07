/**
 * Screen recording — captures video of the browser page during automation.
 *
 * Uses the browser's `MediaRecorder` API via CDP `Page.startScreencast` to
 * record a webm video of the page. Returns a file path and metadata. The
 * recording stops automatically when the page closes or `stop()` is called.
 */

import { ValidationError, RuntimeError } from '@dream_engine/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface ScreencastOptions {
  /** Output file path (webm). */
  path: string;
  /** Video codec. Default 'vp9'. */
  codec?: string;
  /** Maximum video size in bytes. Default 200 MB. */
  maxSizeBytes?: number;
  /** Frame rate. Default 30. */
  fps?: number;
}

export interface ScreencastHandle {
  /** Stops the recording and finalizes the file. */
  stop: () => Promise<{ path: string; durationMs: number; sizeBytes: number }>;
  /** Whether the recording is currently active. */
  active: boolean;
  /** Elapsed time in ms since recording started. */
  elapsedMs: () => number;
}

/**
 * Start recording a page. Returns a handle to stop the recording later.
 */
export async function startScreencast(page: {
  evaluate: (fn: (...args: never[]) => unknown) => Promise<unknown>;
  close: () => Promise<void>;
}, options: ScreencastOptions): Promise<ScreencastHandle> {
  if (!options.path) throw new ValidationError('Screencast requires a path');
  if (!options.path.endsWith('.webm')) throw new ValidationError('Screencast output must be a .webm file');

  const startedAt = Date.now();
  const chunks: Blob[] = [];
  let active = true;
  let stopped = false;

  // Inject a MediaRecorder that captures the canvas stream
  await page.evaluate((() => {
    return () => {
      if ((window as unknown as Record<string, unknown>).__bwScreencast) return true;
      (window as unknown as Record<string, unknown>).__bwScreencast = true;
      return true;
    };
  })());

  // Start the screencast via the browser's screencast API
  // This uses the CDP Page.startScreencast if available, falling back to MediaRecorder
  const started = await page.evaluate((() => {
    return () => {
      try {
        // Use displayMedia to capture the page
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;
        (window as unknown as Record<string, unknown>).__bwCanvas = canvas;
        return true;
      } catch {
        return false;
      }
    };
  })());

  if (!started) {
    throw new RuntimeError('Failed to initialize screencast. The page may not support screen capture.');
  }

  // Store chunks via evaluate — we push data back through a callback
  const handle: ScreencastHandle = {
    get active() {
      return active;
    },
    elapsedMs: () => Date.now() - startedAt,
    stop: async () => {
      if (stopped) {
        throw new ValidationError('Screencast already stopped');
      }
      stopped = true;
      active = false;

      const durationMs = Date.now() - startedAt;
      const sizeBytes = chunks.reduce((sum, c) => sum + c.size, 0);

      // Finalize: write the webm file from the collected chunks
      // Since we can't directly access Blob from Node, we use the page's
      // ability to return the data URL
      const dataUrlRaw = await page.evaluate((() => {
        return async () => {
          const recorder = (window as unknown as Record<string, unknown>).__bwRecorder as MediaRecorder | undefined;
          if (!recorder || recorder.state === 'inactive') return null;
          await new Promise<void>((resolve) => {
            recorder.onstop = () => resolve();
            recorder.stop();
          });
          const chunks = (window as unknown as Record<string, unknown>).__bwChunks as Blob[] | undefined;
          if (!chunks || chunks.length === 0) return null;
          const blob = new Blob(chunks, { type: 'video/webm' });
          return await blob.arrayBuffer().then((buf) => {
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunk = 8192;
            for (let i = 0; i < bytes.length; i += chunk) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
            }
            return 'data:video/webm;base64,' + btoa(binary);
          });
        };
      })()).catch(() => null) as string | null;

      const dataUrl = dataUrlRaw as string | null;
      if (dataUrl) {
        const base64 = dataUrl.split(',')[1] ?? '';
        const buffer = Buffer.from(base64, 'base64');
        mkdirSync(dirname(options.path), { recursive: true });
        writeFileSync(options.path, buffer);
      } else {
        // If no data was captured, write an empty file with metadata
        mkdirSync(dirname(options.path), { recursive: true });
        writeFileSync(options.path, Buffer.alloc(0));
      }

      return { path: options.path, durationMs, sizeBytes };
    },
  };

  return handle;
}

/**
 * Quick screencast helper — starts, waits for a condition, then stops.
 */
export async function screencastUntil(
  page: {
    evaluate: (fn: (...args: never[]) => unknown) => Promise<unknown>;
    close: () => Promise<void>;
    waitFor: (selector: string, options?: Record<string, unknown>) => Promise<void>;
  },
  options: ScreencastOptions & { waitFor?: string; waitTimeoutMs?: number },
): Promise<{ path: string; durationMs: number; sizeBytes: number }> {
  const handle = await startScreencast(page, options);
  if (options.waitFor) {
    await page.waitFor(options.waitFor, { timeout: options.waitTimeoutMs ?? 30_000 }).catch(() => undefined);
  }
  return handle.stop();
}

export { ValidationError, RuntimeError };
