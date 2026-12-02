import { redactValue } from './redact.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export interface LogRecord {
  time: string;
  level: Exclude<LogLevel, 'silent'>;
  scope: string;
  message: string;
  data?: unknown;
}

export type LogSink = (record: LogRecord) => void;

/** Writes newline-delimited JSON to stderr (keeps stdout free for CLI/MCP output). */
export const jsonStderrSink: LogSink = (record) => {
  process.stderr.write(`${JSON.stringify(record)}\n`);
};

/** Human-readable stderr sink. */
export const prettyStderrSink: LogSink = (record) => {
  const data = record.data === undefined ? '' : ` ${JSON.stringify(record.data)}`;
  process.stderr.write(`${record.time} ${record.level.toUpperCase().padEnd(5)} [${record.scope}] ${record.message}${data}\n`);
};

/** Structured logger with automatic redaction of sensitive values. */
export class Logger {
  private readonly level: number;

  constructor(
    private readonly scope: string = 'bashirweb',
    private readonly options: { level?: LogLevel; sink?: LogSink } = {},
  ) {
    this.level = LEVELS[options.level ?? 'warn'];
  }

  child(scope: string): Logger {
    return new Logger(`${this.scope}:${scope}`, this.options);
  }

  isEnabled(level: Exclude<LogLevel, 'silent'>): boolean {
    return LEVELS[level] >= this.level;
  }

  debug(message: string, data?: unknown): void {
    this.write('debug', message, data);
  }
  info(message: string, data?: unknown): void {
    this.write('info', message, data);
  }
  warn(message: string, data?: unknown): void {
    this.write('warn', message, data);
  }
  error(message: string, data?: unknown): void {
    this.write('error', message, data);
  }

  private write(level: Exclude<LogLevel, 'silent'>, message: string, data?: unknown): void {
    if (!this.isEnabled(level)) return;
    const record: LogRecord = { time: new Date().toISOString(), level, scope: this.scope, message };
    if (data !== undefined) record.data = redactValue(data);
    (this.options.sink ?? prettyStderrSink)(record);
  }
}

/** A logger that discards everything. */
export const silentLogger = new Logger('bashirweb', { level: 'silent' });
