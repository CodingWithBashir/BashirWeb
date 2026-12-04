/** Header names whose values must never be logged. */
export const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-amz-security-token',
]);

const SENSITIVE_KEY_PATTERN =
  /(pass(word|wd)?|secret|token|api[-_]?key|apikey|authorization|cookie|session[-_]?id|credential|private[-_]?key|access[-_]?key|bearer|otp|pin|cvv|card[-_]?number)/i;

const SENSITIVE_QUERY_PATTERN =
  /^(access_token|refresh_token|id_token|token|api_key|apikey|key|secret|password|pass|auth|signature|sig|session|sessionid|code)$/i;

export const REDACTED = '[REDACTED]';

/** Returns true when an object key name suggests it holds a secret. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

/** Redacts sensitive query parameters and embedded credentials from a URL string. */
export function redactUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return input;
  }
  if (url.username) url.username = REDACTED;
  if (url.password) url.password = REDACTED;
  for (const key of [...url.searchParams.keys()]) {
    if (SENSITIVE_QUERY_PATTERN.test(key)) url.searchParams.set(key, REDACTED);
  }
  // URL serialization percent-encodes the brackets; keep the marker readable.
  return url.toString().replace(/%5BREDACTED%5D/g, REDACTED);
}

/** Redacts sensitive HTTP header values. */
export function redactHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    out[name] = SENSITIVE_HEADER_NAMES.has(lower) || isSensitiveKey(lower) ? REDACTED : Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

const INLINE_SECRET_PATTERNS: RegExp[] = [
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];

/** Redacts well-known secret formats (bearer tokens, JWTs, API keys) inside free text. */
export function redactText(text: string): string {
  let out = text;
  for (const pattern of INLINE_SECRET_PATTERNS) {
    out = out.replace(pattern, (match) => {
      const scheme = /^(Bearer|Basic)\s/i.exec(match);
      return scheme ? `${scheme[1]} ${REDACTED}` : REDACTED;
    });
  }
  // Any scheme: http(s), ws(s), postgres://user:pass@host, redis://, ...
  out = out.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, (m) => redactUrl(m));
  return out;
}

/**
 * Deeply redacts a value: sensitive keys are replaced, URLs and strings are scrubbed.
 * Cycles are handled; depth is bounded to keep logs small.
 */
export function redactValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (depth > 8) return '[MaxDepth]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) return { name: value.name, message: redactText(value.message) };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return `[Binary ${value.byteLength} bytes]`;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = isSensitiveKey(key) && v !== null && v !== undefined && typeof v !== 'boolean' ? REDACTED : redactValue(v, depth + 1, seen);
  }
  return out;
}
