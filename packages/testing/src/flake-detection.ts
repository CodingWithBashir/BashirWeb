/**
 * Test Flake Detection — detects unreliable tests by running them repeatedly
 * and tracking pass/fail variance.
 *
 * Runs a test function N times, records the results, and computes a
 * flake score (0–1, where 1 = completely flaky). Tests with a flake score
 * above the threshold are flagged for review.
 */

import { ValidationError } from '@dream_engine/core';

export interface FlakeRunResult {
  /** Run index (1-based). */
  run: number;
  /** Whether the test passed. */
  passed: boolean;
  /** Duration in ms. */
  durationMs: number;
  /** Error message if failed. */
  error?: string;
}

export interface FlakeRun {
  /** Test pass/fail result. */
  passed: boolean;
  /** Duration in ms. */
  durationMs: number;
  /** Error message if failed. */
  error?: string;
}

export interface FlakeOptions {
  /** Number of runs. Default 10. */
  runs?: number;
}

export interface FlakeReport {
  /** Total runs. */
  totalRuns: number;
  /** Number of passes. */
  passes: number;
  /** Number of failures. */
  failures: number;
  /** Flake score 0–1 (1 = completely flaky). */
  flakeScore: number;
  /** Whether the test is considered flaky. */
  isFlaky: boolean;
  /** Individual run results. */
  runs: FlakeRunResult[];
  /** Average duration in ms. */
  avgDurationMs: number;
  /** Duration variance (standard deviation). */
  durationStdDev: number;
  /** Recommendation. */
  recommendation: string;
}

export interface FlakeDetectionOptions {
  /** Number of times to run the test. Default 10. */
  runs?: number;
  /** Flake score threshold (0–1). Default 0.3. */
  threshold?: number;
  /** Minimum passes required. Default: runs / 2. */
  minPasses?: number;
}

/**
 * Runs a test function repeatedly and analyzes its reliability.
 */
export async function detectFlake(
  testFn: () => Promise<boolean>,
  options: FlakeDetectionOptions = {},
): Promise<FlakeReport> {
  const runs = options.runs ?? 10;
  const threshold = options.threshold ?? 0.3;
  const minPasses = options.minPasses ?? Math.ceil(runs / 2);

  if (runs < 3) throw new ValidationError('Flake detection requires at least 3 runs');

  const results: FlakeRunResult[] = [];
  const durations: number[] = [];

  for (let i = 1; i <= runs; i++) {
    const start = Date.now();
    try {
      const passed = await testFn();
      const durationMs = Date.now() - start;
      results.push({ run: i, passed, durationMs });
      durations.push(durationMs);
    } catch (error) {
      const durationMs = Date.now() - start;
      results.push({ run: i, passed: false, durationMs, error: (error as Error).message });
      durations.push(durationMs);
    }
  }

  const passes = results.filter((r) => r.passed).length;
  const failures = results.length - passes;

  // Flake score: based on variance in results.
  // If all pass or all fail consistently, score is 0.
  // If pass/fail alternates, score is 1.
  const passRatio = passes / results.length;
  // Variance-based score: use the standard deviation of pass/fail as a proxy
  const passValues: number[] = results.map((r) => (r.passed ? 1 : 0));
  const mean = passValues.reduce((a, b) => a + b, 0) / passValues.length;
  const variance = passValues.reduce((a, b) => a + (b - mean) ** 2, 0) / passValues.length;
  const stdDev = Math.sqrt(variance);
  const flakeScore = Math.min(1, stdDev * 2); // stdDev max is 0.5, so *2 gives max 1

  const isFlaky = flakeScore > threshold || passes < minPasses;

  const avgDuration: number = durations.reduce((a: number, b: number) => a + b, 0) / durations.length;
  const avgSq = durations.reduce((a, b) => a + b * b, 0) / durations.length;
  const durationStdDev = Math.sqrt(Math.max(0, avgSq - avgDuration * avgDuration));

  let recommendation: string;
  if (flakeScore === 0 && passes === runs) {
    recommendation = '✅ Test is stable — no flake detected.';
  } else if (isFlaky) {
    recommendation = `⚠ Test is flaky (${flakeScore.toFixed(2)}). ${failures} out of ${runs} runs failed. Investigate timing issues, race conditions, or external dependencies.`;
  } else {
    recommendation = `△ Test is borderline (${flakeScore.toFixed(2)}). ${passes} out of ${runs} passed. Consider running more iterations.`;
  }

  return {
    totalRuns: runs,
    passes,
    failures,
    flakeScore,
    isFlaky,
    runs: results,
    avgDurationMs: Math.round(avgDuration),
    durationStdDev: Math.round(durationStdDev),
    recommendation,
  };
}

/**
 * Runs multiple tests and returns a summary of which are flaky.
 */
export async function detectFlakes(
  tests: Array<{ name: string; fn: () => Promise<boolean> }>,
  options: FlakeDetectionOptions = {},
): Promise<Array<{ name: string; report: FlakeReport }>> {
  const results: Array<{ name: string; report: FlakeReport }> = [];
  for (const test of tests) {
    const report = await detectFlake(test.fn, options);
    results.push({ name: test.name, report });
  }
  return results;
}

export { ValidationError };
