import { randomBytes, randomUUID } from 'node:crypto';

/** Generates a short prefixed random identifier, e.g. `page_3f9a1c2b7d`. */
export function createId(prefix: string, bytes = 6): string {
  return `${prefix}_${randomBytes(bytes).toString('hex')}`;
}

/** Generates a UUID v4. */
export function uuid(): string {
  return randomUUID();
}

/** Generates a high-entropy secret token suitable for API access. */
export function createToken(prefix = 'bw'): string {
  return `${prefix}_${randomBytes(32).toString('base64url')}`;
}
