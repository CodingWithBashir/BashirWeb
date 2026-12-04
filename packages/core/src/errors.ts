import { redactValue } from './redact.js';

/** Error categories used across BashirWeb. */
export type ErrorCode =
  | 'BROWSER_LAUNCH'
  | 'BROWSER_CONNECTION'
  | 'NAVIGATION'
  | 'ELEMENT_NOT_FOUND'
  | 'AMBIGUOUS_ELEMENT'
  | 'INTERACTION'
  | 'TIMEOUT'
  | 'SEARCH'
  | 'CRAWL'
  | 'EXTRACTION'
  | 'SESSION'
  | 'WORKFLOW'
  | 'SECURITY'
  | 'APPROVAL_REQUIRED'
  | 'CONFIGURATION'
  | 'RUNTIME'
  | 'CANCELLED'
  | 'VALIDATION'
  | 'ASSERT'
  | 'TEST';

export interface ErrorOptions {
  /** Structured diagnostic details. Values are redacted before being exposed. */
  details?: Record<string, unknown>;
  /** The underlying error. */
  cause?: unknown;
  /** Whether retrying the operation could succeed. */
  retryable?: boolean;
  /** Suggested remediation shown to developers. */
  hint?: string;
}

/** Structured, JSON-serialisable representation of a BashirWeb error. */
export interface SerializedError {
  name: string;
  code: ErrorCode;
  message: string;
  retryable: boolean;
  hint?: string;
  details?: Record<string, unknown>;
  cause?: string;
}

/** Base class for every error thrown by BashirWeb. */
export class BashirWebError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details: Record<string, unknown>;
  readonly hint: string | undefined;

  constructor(code: ErrorCode, message: string, options: ErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.details = (redactValue(options.details ?? {}) as Record<string, unknown>) ?? {};
    this.hint = options.hint;
  }

  toJSON(): SerializedError {
    const out: SerializedError = {
      name: this.name,
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
    if (this.hint) out.hint = this.hint;
    if (Object.keys(this.details).length > 0) out.details = this.details;
    if (this.cause !== undefined) out.cause = this.cause instanceof Error ? this.cause.message : String(this.cause);
    return out;
  }
}

export class BrowserLaunchError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('BROWSER_LAUNCH', message, options);
  }
}
export class BrowserConnectionError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('BROWSER_CONNECTION', message, { retryable: true, ...options });
  }
}
export class NavigationError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('NAVIGATION', message, options);
  }
}
export class ElementNotFoundError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('ELEMENT_NOT_FOUND', message, options);
  }
}
export class AmbiguousElementError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('AMBIGUOUS_ELEMENT', message, options);
  }
}
export class InteractionError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('INTERACTION', message, options);
  }
}
export class TimeoutError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('TIMEOUT', message, { retryable: true, ...options });
  }
}
export class SearchError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('SEARCH', message, options);
  }
}
export class CrawlError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('CRAWL', message, options);
  }
}
export class ExtractionError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('EXTRACTION', message, options);
  }
}
export class SessionError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('SESSION', message, options);
  }
}
export class WorkflowError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('WORKFLOW', message, options);
  }
}
export class SecurityError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('SECURITY', message, { ...options, retryable: false });
  }
}
/** Thrown when a consequential action requires human approval that was not granted. */
export class ApprovalRequiredError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('APPROVAL_REQUIRED', message, { ...options, retryable: false });
  }
}
export class ConfigurationError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('CONFIGURATION', message, options);
  }
}
export class RuntimeError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('RUNTIME', message, options);
  }
}
export class CancelledError extends BashirWebError {
  constructor(message = 'Operation was cancelled', options?: ErrorOptions) {
    super('CANCELLED', message, { ...options, retryable: false });
  }
}
export class ValidationError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('VALIDATION', message, options);
  }
}

/** Assertion failure from `expect()` and test matchers. */
export class AssertionError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('ASSERT', message, options);
  }
}

/** Failure originating from the test framework (runner, fixtures, hooks). */
export class TestError extends BashirWebError {
  constructor(message: string, options?: ErrorOptions) {
    super('TEST', message, options);
  }
}

const TRANSIENT_NETWORK_PATTERNS = [
  /ECONNRESET/i,
  /ECONNREFUSED/i,
  /ETIMEDOUT/i,
  /EAI_AGAIN/i,
  /socket hang up/i,
  /net::ERR_CONNECTION_RESET/i,
  /net::ERR_CONNECTION_CLOSED/i,
  /net::ERR_NETWORK_CHANGED/i,
  /net::ERR_TIMED_OUT/i,
  /net::ERR_CONNECTION_TIMED_OUT/i,
  /net::ERR_EMPTY_RESPONSE/i,
];

/** Returns true when an error looks like a transient network condition. */
export function isTransientNetworkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return TRANSIENT_NETWORK_PATTERNS.some((p) => p.test(message));
}

/**
 * Converts any thrown value into a BashirWebError.
 * Playwright timeout errors become TimeoutError; transient network errors become retryable.
 */
export function toBashirWebError(error: unknown, fallback: ErrorCode = 'RUNTIME'): BashirWebError {
  if (error instanceof BashirWebError) return error;
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || /Timeout \d+ms exceeded/i.test(error.message)) {
      return new TimeoutError(firstLine(error.message), { cause: error });
    }
    if (error.name === 'AbortError') return new CancelledError(firstLine(error.message), { cause: error });
    return new BashirWebError(fallback, firstLine(error.message), {
      cause: error,
      retryable: isTransientNetworkError(error),
    });
  }
  return new BashirWebError(fallback, String(error));
}

/** Serialises any error to a structured, redacted object safe for logs and API responses. */
export function serializeError(error: unknown): SerializedError {
  return toBashirWebError(error).toJSON();
}

function firstLine(message: string): string {
  const line = message.split('\n')[0] ?? message;
  return line.length > 500 ? `${line.slice(0, 500)}…` : line;
}
