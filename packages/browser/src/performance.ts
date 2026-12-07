/**
 * Performance profiling — collects Lighthouse-style web performance metrics.
 *
 * Uses the browser's `PerformanceObserver` API to capture Core Web Vitals and
 * additional timing metrics without requiring the Lighthouse CLI. Returns a
 * structured report with scores, raw values, and recommendations.
 */

import type { PageAdapter } from './adapter/types.js';

export interface PerformanceMetric {
  name: string;
  /** Raw value in the metric's native unit (ms, score, etc.). */
  value: number;
  /** Unit: 'ms' | 'score' | 'bytes' | 'count'. */
  unit: 'ms' | 'score' | 'bytes' | 'count';
  /** 0–100 score (computed from the value against thresholds). */
  score: number;
  /** Good / needs-improvement / poor rating. */
  rating: 'good' | 'needs-improvement' | 'poor';
  /** Human-readable description. */
  description: string;
}

export interface PerformanceReport {
  metrics: PerformanceMetric[];
  /** Overall performance score 0–100. */
  overallScore: number;
  /** Overall rating. */
  overallRating: 'good' | 'needs-improvement' | 'poor';
  /** Timing breakdown from the navigation entry. */
  timing: {
    domContentLoaded: number;
    loadComplete: number;
    domInteractive: number;
    domComplete: number;
    responseStart: number;
    responseEnd: number;
    transferSize: number;
    encodedBodySize: number;
    decodedBodySize: number;
  } | null;
  /** Resource counts by type. */
  resources: Record<string, number>;
  /** Total transfer size in bytes. */
  totalTransferSize: number;
}

const LCP_THRESHOLDS = { good: 2500, poor: 4000 };
const FCP_THRESHOLDS = { good: 1800, poor: 3000 };
const TTI_THRESHOLDS = { good: 3000, poor: 5000 };

function scoreMetric(value: number, good: number, poor: number): number {
  if (value <= good) return 100;
  if (value >= poor) return 0;
  return Math.round(((poor - value) / (poor - good)) * 100);
}

function ratingFor(value: number, good: number, poor: number): 'good' | 'needs-improvement' | 'poor' {
  if (value <= good) return 'good';
  if (value >= poor) return 'poor';
  return 'needs-improvement';
}

/**
 * Collect performance metrics from a page using the Performance API.
 */
export async function collectPerformance(page: PageAdapter): Promise<PerformanceReport> {
  const result = await page.evaluate((_arg: undefined) => {
    const navEntry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const paintEntries = performance.getEntriesByType('paint');
    const lcpEntry = performance.getEntriesByType('largest-contentful-paint')[0] as PerformanceEntry | undefined;

    const fcpEntry = paintEntries.find((e) => e.name === 'first-contentful-paint');
    const lcpValue = lcpEntry?.startTime ?? 0;

    // Estimate TTI (Time to Interactive): FCP + longest long task
    const longTasks = performance.getEntriesByType('longtask');
    const longestLongTask = longTasks.length > 0 ? Math.max(...longTasks.map((t) => (t as PerformanceEntry).duration)) : 0;
    const tti = fcpEntry ? fcpEntry.startTime + longestLongTask : 0;

    // Resource counts
    const resources: Record<string, number> = {};
    let totalTransferSize = 0;
    for (const entry of performance.getEntriesByType('resource')) {
      const type = (entry as { initiatorType?: string }).initiatorType || 'other';
      resources[type] = (resources[type] ?? 0) + 1;
      totalTransferSize += (entry as { transferSize?: number }).transferSize || 0;
    }

    return {
      timing: navEntry
        ? {
            domContentLoaded: navEntry.domContentLoadedEventEnd - navEntry.startTime,
            loadComplete: navEntry.loadEventEnd - navEntry.startTime,
            domInteractive: navEntry.domInteractive - navEntry.startTime,
            domComplete: navEntry.domComplete - navEntry.startTime,
            responseStart: navEntry.responseStart - navEntry.startTime,
            responseEnd: navEntry.responseEnd - navEntry.startTime,
            transferSize: navEntry.transferSize,
            encodedBodySize: navEntry.encodedBodySize,
            decodedBodySize: navEntry.decodedBodySize,
          }
        : null,
      lcp: lcpValue,
      fcp: fcpEntry?.startTime ?? 0,
      tti,
      resources,
      totalTransferSize,
    };
  }, undefined);

  const metrics: PerformanceMetric[] = [];

  if (result.lcp > 0) {
    const score = scoreMetric(result.lcp, LCP_THRESHOLDS.good, LCP_THRESHOLDS.poor);
    metrics.push({
      name: 'LCP (Largest Contentful Paint)',
      value: Math.round(result.lcp),
      unit: 'ms',
      score,
      rating: ratingFor(result.lcp, LCP_THRESHOLDS.good, LCP_THRESHOLDS.poor),
      description: 'Time until the largest contentful element is rendered.',
    });
  }

  if (result.fcp > 0) {
    const score = scoreMetric(result.fcp, FCP_THRESHOLDS.good, FCP_THRESHOLDS.poor);
    metrics.push({
      name: 'FCP (First Contentful Paint)',
      value: Math.round(result.fcp),
      unit: 'ms',
      score,
      rating: ratingFor(result.fcp, FCP_THRESHOLDS.good, FCP_THRESHOLDS.poor),
      description: 'Time until the first contentful paint.',
    });
  }

  if (result.tti > 0) {
    const score = scoreMetric(result.tti, TTI_THRESHOLDS.good, TTI_THRESHOLDS.poor);
    metrics.push({
      name: 'TTI (Time to Interactive)',
      value: Math.round(result.tti),
      unit: 'ms',
      score,
      rating: ratingFor(result.tti, TTI_THRESHOLDS.good, TTI_THRESHOLDS.poor),
      description: 'Time until the page is fully interactive.',
    });
  }

  if (result.timing) {
    const t = result.timing;
    if (t.domContentLoaded > 0) {
      metrics.push({
        name: 'DOM Content Loaded',
        value: Math.round(t.domContentLoaded),
        unit: 'ms',
        score: scoreMetric(t.domContentLoaded, 1000, 3000),
        rating: ratingFor(t.domContentLoaded, 1000, 3000),
        description: 'Time until HTML is fully parsed and DOMContentLoaded fires.',
      });
    }
    if (t.loadComplete > 0) {
      metrics.push({
        name: 'Load Complete',
        value: Math.round(t.loadComplete),
        unit: 'ms',
        score: scoreMetric(t.loadComplete, 2000, 5000),
        rating: ratingFor(t.loadComplete, 2000, 5000),
        description: 'Time until the load event fires (all resources loaded).',
      });
    }
    if (t.transferSize > 0) {
      metrics.push({
        name: 'Transfer Size',
        value: t.transferSize,
        unit: 'bytes',
        score: scoreMetric(t.transferSize, 500_000, 2_000_000),
        rating: ratingFor(t.transferSize, 500_000, 2_000_000),
        description: 'Total bytes transferred for the main document.',
      });
    }
  }

  const overallScore = metrics.length > 0
    ? Math.round(metrics.reduce((sum, m) => sum + m.score, 0) / metrics.length)
    : 0;

  const overallRating = overallScore >= 90 ? 'good' : overallScore >= 50 ? 'needs-improvement' : 'poor';

  return {
    metrics,
    overallScore,
    overallRating,
    timing: result.timing,
    resources: result.resources,
    totalTransferSize: result.totalTransferSize,
  };
}

/**
 * Run a performance report and optionally print it to stdout.
 */
export async function profilePerformance(
  page: PageAdapter,
  options: { json?: boolean } = {},
): Promise<PerformanceReport> {
  const report = await collectPerformance(page);
  if (!options.json) {
    process.stdout.write(`\nPerformance Report (Overall: ${report.overallScore}/100 — ${report.overallRating})\n`);
    process.stdout.write('─'.repeat(70) + '\n');
    for (const m of report.metrics) {
      const ratingMark = m.rating === 'good' ? '✓' : m.rating === 'needs-improvement' ? '△' : '✗';
      const valueStr = m.unit === 'ms' ? `${m.value}ms` : m.unit === 'bytes' ? `${(m.value / 1024).toFixed(1)} KB` : String(m.value);
      process.stdout.write(`  ${ratingMark} ${m.name.padEnd(40)} ${valueStr.padEnd(12)} ${m.score}/100  ${m.rating}\n`);
    }
    if (report.resources) {
      process.stdout.write('─'.repeat(70) + '\n');
      process.stdout.write(`  Resources: ${Object.entries(report.resources).map(([k, v]) => `${k}(${v})`).join(', ')}\n`);
    }
    process.stdout.write('\n');
  }
  return report;
}
