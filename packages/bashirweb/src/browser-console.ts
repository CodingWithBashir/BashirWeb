import { serializeError, type SerializedError } from '@dream_engine/core';
import type { AgentTask } from '@dream_engine/agent';

/**
 * A live console for the Agent 1 browser operator. Receives step events and
 * renders them as a streaming text log. Each entry records the step index, tool,
 * status, reasoning, and a short summary.
 *
 * The console never logs secrets — tool arguments and results are summarised
 * rather than dumped verbatim.
 */

export interface ConsoleEntry {
  index: number;
  tool: string;
  status: 'ok' | 'failed' | 'skipped';
  reasoning: string;
  summary: string;
  at: string;
}

export type ConsoleSink = (line: string) => void;

/**
 * Collects and formats step events from the browser operator into a readable
 * console stream. Can be wired to any text sink (stdout, a web UI, a file).
 */
export class BrowserConsole {
  private log: ConsoleEntry[] = [];
  private sink?: ConsoleSink;

  constructor(sink?: ConsoleSink) {
    this.sink = sink;
  }

  /** Attaches a text sink for live output. */
  onOutput(sink: ConsoleSink): void {
    this.sink = sink;
  }

  /** Records a step event and emits a formatted line. */
  record(index: number, tool: string, status: 'ok' | 'failed' | 'skipped', reasoning: string, summary: string): void {
    const entry: ConsoleEntry = { index, tool, status, reasoning, summary, at: new Date().toISOString() };
    this.log.push(entry);
    const symbol = status === 'ok' ? '✓' : status === 'failed' ? '✗' : '·';
    const line = `[${entry.at}] ${symbol} step ${index}: ${tool} — ${summary}`;
    if (reasoning) {
      this.sink?.(`  ↳ ${reasoning.slice(0, 120)}`);
    }
    this.sink?.(line);
  }

  /** Records a task-level event (start, pause, resume, complete, fail). */
  taskEvent(task: AgentTask, message: string): void {
    const symbol = task.status === 'completed' ? '✓' : task.status === 'paused' ? '⏸' : task.status === 'failed' ? '✗' : task.status === 'cancelled' ? '✕' : '→';
    this.sink?.(`[${new Date().toISOString()}] ${symbol} [${task.id}] ${task.status}: ${message}`);
  }

  /** Returns all recorded entries. */
  get entries(): readonly ConsoleEntry[] {
    return [...this.log];
  }

  /** Clears all recorded entries. */
  clear(): void {
    this.log = [];
  }

  /** Renders the full console as a single text block. */
  render(): string {
    return this.log
      .map((e) => {
        const symbol = e.status === 'ok' ? '✓' : e.status === 'failed' ? '✗' : '·';
        return `[${e.at}] ${symbol} step ${e.index}: ${e.tool} — ${e.summary}`;
      })
      .join('\n');
  }
}

export { serializeError, type SerializedError };
