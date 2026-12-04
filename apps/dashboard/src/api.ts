/**
 * Minimal client for the BashirWeb server API (same origin). Every value shown in the dashboard
 * comes from these calls; nothing is mocked or invented.
 */
import { ref } from 'vue';

const TOKEN_KEY = 'bashirweb.token';

/** Bearer token, kept for this browser tab only (sessionStorage). */
export const token = ref<string>(sessionStorage.getItem(TOKEN_KEY) ?? '');

export function setToken(value: string): void {
  token.value = value.trim();
  if (token.value) sessionStorage.setItem(TOKEN_KEY, token.value);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export async function api<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (token.value) headers['authorization'] = `Bearer ${token.value}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  // Relative path: works behind any proxy or sub-path.
  const res = await fetch(path.replace(/^\//, './'), { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError(`Unexpected response from the server (${res.status})`, res.status, 'RUNTIME');
  }
  if (!res.ok) {
    const e = (data as { error?: { message?: string; code?: string } } | null)?.error;
    throw new ApiError(e?.message ?? `Request failed (${res.status})`, res.status, e?.code ?? 'RUNTIME');
  }
  return data as T;
}

/** Only http(s) links from untrusted results are rendered as links. */
export function safeHref(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  const h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

// Response shapes (subset of the server API, see docs/server.md).

export interface Health {
  status: 'ok' | 'degraded' | 'error';
  version: string;
  uptimeMs: number;
  checks?: {
    engines?: Array<{ engine: string; executablePath: string | null; source: string }>;
    sessions?: { active: number };
    index?: IndexStats | { error: string };
    sources?: Array<{ name: string; type: string }>;
  };
  queue?: Record<string, number>;
}

export interface Info {
  name: string;
  version: string;
  engines: Array<{ engine: string; available: boolean }>;
  search: { mode: string; sources: Array<{ name: string; type: string }> };
  limits: { maxSessionsPerToken: number; maxJobsPerToken: number; rateLimit: { windowMs: number; max: number } };
  pageActions: string[];
  security?: { approval: { mode: string; guardSelectors: boolean } };
  network?: { allowPrivateNetwork: boolean; allowedHosts: string[]; blockedHosts: string[] };
}

export interface IndexStats {
  documents: number;
  duplicates: number;
  domains: number;
  topDomains: Array<{ domain: string; documents: number }>;
  lastIndexedAt: string | null;
  backend: string;
  path: string;
}

export interface SearchResult {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  source: 'index' | 'source' | 'live' | 'cache';
  origin: string;
  providers: string[];
  rank: number;
  score: number | null;
  publishedAt: string | null;
  fetchedAt: string | null;
}

export interface SearchResponse {
  query: string;
  mode: string;
  page: number;
  limit: number;
  total: number | null;
  results: SearchResult[];
  providers: Array<{ name: string; kind: string; status: string; count: number; durationMs: number; error?: string }>;
  cached: boolean;
  generatedAt: string;
  durationMs: number;
  warnings: string[];
}

export interface Job {
  id: string;
  type: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  progress: Record<string, unknown> | null;
  result: unknown;
  error: { message: string; code: string } | null;
}

export interface Session {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string | null;
  pages: Array<{ id: string; url: string }>;
  persisted: boolean;
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: { properties?: Record<string, { type?: string; description?: string }>; required?: string[] };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}
