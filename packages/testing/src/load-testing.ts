/**
 * Load & Stress Testing — simulate concurrent users hitting a page and
 * measure response times, throughput, and bottleneck detection.
 *
 * Runs multiple concurrent browser sessions against a target URL, collects
 * performance metrics, and produces a report with throughput, latency
 * percentiles, and error rates.
 */

import { ValidationError } from '@dream_engine/core';

export interface LoadTestOptions {
  /** Target URL. */
  url: string;
  /** Number of concurrent users. Default 10. */
  users?: number;
  /** Requests per user. Default 5. */
  requestsPerUser?: number;
  /** Ramp-up time in ms. Default 0. */
  rampUpMs?: number;
  /** Request timeout in ms. Default 30000. */
  timeoutMs?: number;
  /** Whether to render the page in a browser. Default true. */
  render?: boolean;
}

export interface LoadTestResult {
  /** Total requests attempted. */
  totalRequests: number;
  /** Successful requests. */
  successful: number;
  /** Failed requests. */
  failed: number;
  /** Error rate (0–1). */
  errorRate: number;
  /** Throughput (requests per second). */
  throughput: number;
  /** Latency statistics in ms. */
  latency: {
    min: number;
    max: number;
    avg: number;
    p50: number;
    p95: number;
    p99: number;
  };
  /** Total test duration in ms. */
  durationMs: number;
  /** Per-user results. */
  userResults: Array<{
    userId: number;
    success: number;
    failed: number;
    avgLatency: number;
  }>;
  /** Bottleneck suggestions. */
  suggestions: string[];
}

/**
 * Runs a load test against a URL.
 * Uses fetch (plain HTTP) by default, or the browser renderer if `render: true`.
 */
export async function runLoadTest(
  options: LoadTestOptions,
  browser?: { newContext: () => Promise<{ newPage: () => Promise<{ goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>; close: () => Promise<void> }>; close: () => Promise<void> }> },
): Promise<LoadTestResult> {
  const users = options.users ?? 10;
  const requestsPerUser = options.requestsPerUser ?? 5;
  const rampUpMs = options.rampUpMs ?? 0;
  const timeoutMs = options.timeoutMs ?? 30_000;

  if (users < 1) throw new ValidationError('At least 1 user required');
  if (requestsPerUser < 1) throw new ValidationError('At least 1 request per user required');

  const allLatencies: number[] = [];
  const userResults: LoadTestResult['userResults'] = [];
  let totalSuccess = 0;
  let totalFailed = 0;

  const startTime = Date.now();

  // Run users concurrently with ramp-up
  const userPromises = Array.from({ length: users }, (_, userIdx) => {
    return (async () => {
      if (rampUpMs > 0) {
        await new Promise((r) => setTimeout(r, (userIdx / users) * rampUpMs));
      }

      const userLatencies: number[] = [];
      let userSuccess = 0;
      let userFailed = 0;

      for (let i = 0; i < requestsPerUser; i++) {
        const reqStart = Date.now();
        try {
          if (browser && options.render !== false) {
            const context = await browser.newContext();
            try {
              const page = await context.newPage();
              await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
              userSuccess++;
              userLatencies.push(Date.now() - reqStart);
            } finally {
              await context.close();
            }
          } else {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
              const res = await fetch(options.url, { signal: controller.signal });
              await res.text();
              userSuccess++;
              userLatencies.push(Date.now() - reqStart);
            } finally {
              clearTimeout(timer);
            }
          }
        } catch {
          userFailed++;
          userLatencies.push(Date.now() - reqStart);
        }
      }

      totalSuccess += userSuccess;
      totalFailed += userFailed;
      allLatencies.push(...userLatencies);

      const avg = userLatencies.reduce((a, b) => a + b, 0) / (userLatencies.length || 1);
      userResults.push({ userId: userIdx + 1, success: userSuccess, failed: userFailed, avgLatency: Math.round(avg) });
    })();
  });

  await Promise.all(userPromises);

  const durationMs = Date.now() - startTime;

  // Compute latency statistics
  const sorted = [...allLatencies].sort((a, b) => a - b);
  const pct = (p: number): number => { const idx = Math.floor((p / 100) * sorted.length); return sorted.length > 0 ? (sorted[idx] ?? 0) : 0; };
  const p50 = pct(50);
  const p95 = pct(95);
  const p99 = pct(99);

  const avg = allLatencies.reduce((a, b) => a + b, 0) / (allLatencies.length || 1);

  const totalRequests = users * requestsPerUser;
  const errorRate = totalRequests > 0 ? totalFailed / totalRequests : 0;
  const throughput = durationMs > 0 ? (totalRequests / durationMs) * 1000 : 0;

  // Bottleneck suggestions
  const suggestions: string[] = [];
  if (errorRate > 0.1) {
    suggestions.push(`High error rate (${(errorRate * 100).toFixed(1)}%) — check server capacity, rate limiting, or target site health.`);
  }
  if (p95 > 5000) {
    suggestions.push(`P95 latency is ${p95}ms — consider caching, CDN, or optimizing server response times.`);
  }
  if (throughput < 5) {
    suggestions.push(`Low throughput (${throughput.toFixed(1)} req/s) — the target may be rate-limiting or the server is under load.`);
  }
  if (sorted.length > 0 && p99 > p95 * 2) {
    suggestions.push(`High latency variance (P99 is ${(p99 / p95).toFixed(1)}× P95) — investigate tail latency causes.`);
  }
  if (suggestions.length === 0) {
    suggestions.push('✅ No obvious bottlenecks detected. Performance is within acceptable ranges.');
  }

  return {
    totalRequests,
    successful: totalSuccess,
    failed: totalFailed,
    errorRate,
    throughput: Math.round(throughput * 10) / 10,
    latency: {
      min: sorted[0] ?? 0,
      max: sorted[sorted.length - 1] ?? 0,
      avg: Math.round(avg),
      p50: pct(50),
      p95: pct(95),
      p99: pct(99),
    },
    durationMs,
    userResults,
    suggestions,
  };
}

/**
 * Runs a quick load test with default settings.
 */
export async function quickLoadTest(url: string, options: Partial<LoadTestOptions> = {}): Promise<LoadTestResult> {
  return runLoadTest({ url, ...options });
}

export { ValidationError };
