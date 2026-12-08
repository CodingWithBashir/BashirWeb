/**
 * Multi-Browser Matrix Testing — runs the same test suite across
 * Chromium, Firefox, and WebKit in parallel and compares results.
 */

import { ValidationError } from '@dream_engine/core';

export interface MatrixTestResult {
  testName: string;
  browser: string;
  passed: boolean;
  durationMs: number;
  error?: string;
}

export interface MatrixReport {
  testName: string;
  results: MatrixTestResult[];
  /** Whether the test passed on all browsers. */
  passed: boolean;
  /** Browsers where the test failed. */
  failures: string[];
  /** Browsers where the test passed. */
  successes: string[];
  /** Consistency score (0–1, 1 = same result on all browsers). */
  consistency: number;
}

export interface MatrixTestOptions {
  browsers: string[];
  /** Run tests in parallel. Default true. */
  parallel?: boolean;
}

/**
 * Runs a test across multiple browsers and produces a matrix report.
 */
export async function runMatrixTest(
  testName: string,
  testFn: (browser: string) => Promise<{ passed: boolean; error?: string }>,
  options: MatrixTestOptions,
): Promise<MatrixReport> {
  if (options.browsers.length === 0) throw new ValidationError('At least one browser required');

  const results: MatrixTestResult[] = [];

  if (options.parallel !== false) {
    const promises = options.browsers.map(async (browser) => {
      const start = Date.now();
      try {
        const r = await testFn(browser);
        return { testName, browser, passed: r.passed, durationMs: Date.now() - start, error: r.error };
      } catch (error) {
        return { testName, browser, passed: false, durationMs: Date.now() - start, error: (error as Error).message };
      }
    });
    results.push(...(await Promise.all(promises)));
  } else {
    for (const browser of options.browsers) {
      const start = Date.now();
      try {
        const r = await testFn(browser);
        results.push({ testName, browser, passed: r.passed, durationMs: Date.now() - start, error: r.error });
      } catch (error) {
        results.push({ testName, browser, passed: false, durationMs: Date.now() - start, error: (error as Error).message });
      }
    }
  }

  const successes = results.filter((r) => r.passed).map((r) => r.browser);
  const failures = results.filter((r) => !r.passed).map((r) => r.browser);
  const consistency = results.length > 0
    ? Math.max(successes.length, failures.length) / results.length
    : 0;

  return {
    testName,
    results,
    passed: failures.length === 0,
    failures,
    successes,
    consistency: Math.round(consistency * 100) / 100,
  };
}

export { ValidationError };
