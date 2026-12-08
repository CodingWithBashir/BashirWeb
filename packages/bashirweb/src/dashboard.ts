/**
 * Dashboard Live Monitoring — real-time monitoring dashboard that tracks
 * test runs, performance metrics, and browser session health.
 *
 * Provides a live data model and an HTTP endpoint that serves a JSON
 * snapshot for a monitoring UI to poll.
 */

import { ValidationError } from '@dream_engine/core';

export interface DashboardMetric {
  name: string;
  value: number;
  unit?: string;
  /** When the metric was last updated. */
  updatedAt: string;
  /** Trend over the last N samples. */
  trend?: number[];
}

export interface DashboardSnapshot {
  /** Overall status. */
  status: 'healthy' | 'warning' | 'critical';
  /** Current timestamp. */
  timestamp: string;
  /** Active browser sessions. */
  activeSessions: number;
  /** Total tests run. */
  totalTests: number;
  /** Passed tests. */
  passed: number;
  /** Failed tests. */
  failed: number;
  /** Test pass rate. */
  passRate: number;
  /** Performance metrics. */
  metrics: DashboardMetric[];
  /** Recent activity log. */
  activity: DashboardActivity[];
}

export interface DashboardActivity {
  type: 'test-start' | 'test-pass' | 'test-fail' | 'session-start' | 'session-end' | 'warning';
  message: string;
  timestamp: string;
}

export interface DashboardOptions {
  /** Max activity log entries. Default 100. */
  maxActivity?: number;
  /** Max trend samples. Default 20. */
  maxTrend?: number;
}

/**
 * Creates a live monitoring dashboard.
 */
export class LiveDashboard {
  private activeSessions = 0;
  private totalTests = 0;
  private passed = 0;
  private failed = 0;
  private metrics = new Map<string, DashboardMetric>();
  private activity: DashboardActivity[] = [];
  private maxActivity: number;
  private maxTrend: number;

  constructor(options: DashboardOptions = {}) {
    this.maxActivity = options.maxActivity ?? 100;
    this.maxTrend = options.maxTrend ?? 20;
  }

  /** Starts a browser session. */
  startSession(): void {
    this.activeSessions++;
    this.log('session-start', `Browser session started (${this.activeSessions} active)`);
  }

  /** Ends a browser session. */
  endSession(): void {
    this.activeSessions = Math.max(0, this.activeSessions - 1);
    this.log('session-end', `Browser session ended (${this.activeSessions} active)`);
  }

  /** Records a test result. */
  recordTest(passed: boolean): void {
    this.totalTests++;
    if (passed) this.passed++;
    else this.failed++;
    this.log(passed ? 'test-pass' : 'test-fail', `Test ${this.totalTests}: ${passed ? 'PASSED' : 'FAILED'}`);

    // Update pass rate metric
    this.setMetric('pass-rate', (this.passed / this.totalTests) * 100, '%');
  }

  /** Records a performance metric. */
  setMetric(name: string, value: number, unit?: string): void {
    const existing = this.metrics.get(name);
    const trend = existing?.trend ? [...existing.trend, value] : [value];
    if (trend.length > this.maxTrend) trend.shift();

    this.metrics.set(name, {
      name,
      value,
      unit,
      updatedAt: new Date().toISOString(),
      trend,
    });
  }

  /** Logs an activity entry. */
  log(type: DashboardActivity['type'], message: string): void {
    this.activity.push({ type, message, timestamp: new Date().toISOString() });
    if (this.activity.length > this.maxActivity) {
      this.activity.shift();
    }
  }

  /** Gets the current snapshot. */
  snapshot(): DashboardSnapshot {
    const passRate = this.totalTests > 0 ? (this.passed / this.totalTests) * 100 : 0;
    let status: DashboardSnapshot['status'] = 'healthy';
    if (this.activeSessions === 0 && this.totalTests > 0 && this.failed / this.totalTests > 0.3) {
      status = 'critical';
    } else if (this.failed / Math.max(this.totalTests, 1) > 0.1) {
      status = 'warning';
    }

    return {
      status,
      timestamp: new Date().toISOString(),
      activeSessions: this.activeSessions,
      totalTests: this.totalTests,
      passed: this.passed,
      failed: this.failed,
      passRate: Math.round(passRate * 10) / 10,
      metrics: [...this.metrics.values()],
      activity: [...this.activity],
    };
  }

  /** Gets a specific metric. */
  getMetric(name: string): DashboardMetric | undefined {
    return this.metrics.get(name);
  }

  /** Clears all data. */
  reset(): void {
    this.activeSessions = 0;
    this.totalTests = 0;
    this.passed = 0;
    this.failed = 0;
    this.metrics.clear();
    this.activity = [];
  }
}

/**
 * Creates a dashboard.
 */
export function createDashboard(options: DashboardOptions = {}): LiveDashboard {
  return new LiveDashboard(options);
}

export { ValidationError };
