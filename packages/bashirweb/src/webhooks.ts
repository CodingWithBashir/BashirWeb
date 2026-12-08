/**
 * Webhook & Event-Driven Automation — triggers workflows and tasks based
 * on external events (GitHub push, Slack message, scheduled cron, etc.).
 *
 * Provides a lightweight webhook receiver that can be mounted on the
 * BashirWeb HTTP server, plus a scheduler for cron-based triggers.
 */

import { ValidationError, RuntimeError } from '@dream_engine/core';
import { createHmac } from 'node:crypto';
import type { WorkflowDefinition } from '@dream_engine/workflow';

/** Minimal workflow engine interface for webhooks. */
export interface WebhookWorkflowEngine {
  start(workflow: WorkflowDefinition, opts?: { inputs?: Record<string, unknown> }): { done: Promise<void> };
}

export interface WebhookConfig {
  /** Unique webhook ID. */
  id: string;
  /** Event type to listen for (e.g., 'github.push', 'slack.message'). */
  event: string;
  /** Workflow to run when triggered. */
  workflow: string | WorkflowDefinition;
  /** Optional HMAC secret for signature verification. */
  secret?: string;
  /** Optional filter predicate. */
  filter?: (payload: unknown) => boolean;
  /** Whether the webhook is enabled. Default true. */
  enabled?: boolean;
}

export interface WebhookTrigger {
  config: WebhookConfig;
  triggeredAt: string;
  payload: unknown;
  status: 'success' | 'failed' | 'skipped';
  error?: string;
}

export interface WebhookReceiver {
  /** Registers a webhook. */
  register: (config: WebhookConfig) => void;
  /** Unregisters a webhook by ID. */
  unregister: (id: string) => void;
  /** Lists all registered webhooks. */
  list: () => WebhookConfig[];
  /** Handles an incoming webhook request. */
  handle: (event: string, payload: unknown, headers?: Record<string, string>) => Promise<WebhookTrigger>;
  /** Gets trigger history. */
  history: (limit?: number) => WebhookTrigger[];
}

/**
 * Creates a webhook receiver that triggers workflows on events.
 */
export function createWebhookReceiver(workflowEngine: WebhookWorkflowEngine): WebhookReceiver {
  const webhooks = new Map<string, WebhookConfig>();
  const triggers: WebhookTrigger[] = [];

  return {
    register(config: WebhookConfig) {
      if (!config.id) throw new ValidationError('Webhook requires an id');
      if (!config.event) throw new ValidationError('Webhook requires an event type');
      webhooks.set(config.id, { ...config, enabled: config.enabled ?? true });
    },

    unregister(id: string) {
      webhooks.delete(id);
    },

    list() {
      return [...webhooks.values()];
    },

    async handle(event: string, payload: unknown, headers?: Record<string, string>): Promise<WebhookTrigger> {
      const matching = [...webhooks.values()].filter((w) => w.event === event && w.enabled);

      if (matching.length === 0) {
        throw new RuntimeError(`No webhook registered for event "${event}"`);
      }

      // Verify HMAC if secret is set
      for (const webhook of matching) {
        if (webhook.secret && headers) {
          const signature = headers['x-hub-signature-256'] ?? headers['x-slack-signature'];
          if (!signature) {
            triggers.push({ config: webhook, triggeredAt: new Date().toISOString(), payload, status: 'skipped', error: 'Missing HMAC signature' });
            continue;
          }
          const expected = createHmac('sha256', webhook.secret).update(JSON.stringify(payload)).digest('hex');
          const received = signature.replace('sha256=', '');
          if (expected !== received) {
            triggers.push({ config: webhook, triggeredAt: new Date().toISOString(), payload, status: 'skipped', error: 'Invalid HMAC signature' });
            continue;
          }
        }

        // Apply filter
        if (webhook.filter && !webhook.filter(payload)) {
          triggers.push({ config: webhook, triggeredAt: new Date().toISOString(), payload, status: 'skipped', error: 'Filtered out' });
          continue;
        }

        // Run the workflow
        try {
          const workflow = typeof webhook.workflow === 'string' ? webhook.workflow : webhook.workflow;
          const run = workflowEngine.start(workflow as WorkflowDefinition, { inputs: { event, payload } });
          await run.done;
          triggers.push({ config: webhook, triggeredAt: new Date().toISOString(), payload, status: 'success' });
        } catch (error) {
          triggers.push({ config: webhook, triggeredAt: new Date().toISOString(), payload, status: 'failed', error: (error as Error).message });
        }
      }

      return triggers[triggers.length - 1]!;
    },

    history(limit = 20) {
      return triggers.slice(-limit).reverse();
    },
  };
}

/**
 * Cron scheduler for periodic task execution.
 */
export class CronScheduler {
  private jobs = new Map<string, { cron: string; fn: () => Promise<void>; nextRun: number; timer?: NodeJS.Timeout }>();
  private running = false;

  /** Parses a simple cron expression (minute hour day month *) into a next-run time. */
  private parseCron(cron: string): { minutes: number[]; hours: number[]; days: number[]; months: number[] } {
    const parts = cron.trim().split(/\s+/);
    if (parts.length !== 5) throw new ValidationError(`Invalid cron expression: "${cron}" (expected 5 fields)`);

    const parseField = (field: string, max: number): number[] => {
      if (field === '*') return Array.from({ length: max + 1 }, (_, i) => i);
      return field.split(',').map((v) => {
        const n = parseInt(v, 10);
        if (n < 0 || n > max) throw new ValidationError(`Invalid cron value "${v}" (0–${max})`);
        return n;
      });
    };

    return {
      minutes: parseField(parts[0]!, 59),
      hours: parseField(parts[1]!, 23),
      days: parseField(parts[2]!, 31),
      months: parseField(parts[3]!, 12),
    };
  }

  /** Computes the next run time for a cron expression. */
  private nextRunTime(cron: string): number {
    const { minutes, hours, days, months } = this.parseCron(cron);
    const now = new Date();
    const next = new Date(now.getTime() + 60_000); // Start from next minute

    while (true) {
      if (!months.includes(next.getMonth() + 1)) {
        next.setMonth(next.getMonth() + 1, 1);
        next.setHours(0, 0, 0, 0);
        continue;
      }
      if (!days.includes(next.getDate())) {
        next.setDate(next.getDate() + 1);
        next.setHours(0, 0, 0, 0);
        continue;
      }
      if (!hours.includes(next.getHours())) {
        next.setHours(next.getHours() + 1, 0, 0, 0);
        continue;
      }
      if (!minutes.includes(next.getMinutes())) {
        next.setMinutes(next.getMinutes() + 1, 0, 0);
        continue;
      }
      return next.getTime();
    }
  }

  /** Schedules a job. */
  schedule(id: string, cron: string, fn: () => Promise<void>): void {
    if (this.jobs.has(id)) this.unschedule(id);
    const nextRun = this.nextRunTime(cron);
    this.jobs.set(id, { cron, fn, nextRun });
    this.reschedule();
  }

  /** Unschedules a job. */
  unschedule(id: string): void {
    const job = this.jobs.get(id);
    if (job?.timer) clearTimeout(job.timer);
    this.jobs.delete(id);
  }

  /** Lists all scheduled jobs. */
  list(): Array<{ id: string; cron: string; nextRun: number }> {
    return [...this.jobs.entries()].map(([id, job]) => ({ id, cron: job.cron, nextRun: job.nextRun }));
  }

  /** Starts the scheduler loop. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.reschedule();
  }

  /** Stops the scheduler. */
  stop(): void {
    this.running = false;
    for (const [, job] of this.jobs) {
      if (job.timer) clearTimeout(job.timer);
    }
  }

  private reschedule(): void {
    if (!this.running) return;
    const now = Date.now();
    const nextRuns = [...this.jobs.values()].map((j) => j.nextRun);
    const earliest = Math.min(...nextRuns);
    const delay = Math.max(0, earliest - now);

    // Clear existing timers and set a new one for the earliest job
    for (const [, job] of this.jobs) {
      if (job.timer) clearTimeout(job.timer);
    }

    const timer = setTimeout(() => {
      for (const [id, job] of this.jobs) {
        if (job.nextRun <= Date.now()) {
          void job.fn().catch(() => undefined);
          job.nextRun = this.nextRunTime(job.cron);
        }
      }
      this.reschedule();
    }, delay);

    for (const [id, job] of this.jobs) {
      job.timer = id === [...this.jobs.keys()][0] ? timer : job.timer;
    }
  }
}

export { ValidationError, RuntimeError };
