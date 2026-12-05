import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable } from 'node:stream';
import { CrawlError, SecurityError, TimeoutError, redactUrl, type BashirWebError } from '@dream_engine/core';
import type { NetworkPolicy } from '@dream_engine/security';

export interface FetchOptions {
  timeout?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  /** Accept header (default prefers HTML). */
  accept?: string;
  signal?: AbortSignal;
  method?: 'GET' | 'HEAD';
}

export interface FetchResult {
  requestedUrl: string;
  url: string;
  status: number;
  headers: Record<string, string>;
  contentType: string;
  body: string;
  bytes: number;
  truncated: boolean;
  redirects: string[];
  durationMs: number;
  fetchedAt: string;
}

function charsetOf(contentType: string): string {
  const m = /charset=["']?([\w-]+)/i.exec(contentType);
  return (m?.[1] ?? 'utf-8').toLowerCase();
}

function decode(buffer: Buffer, contentType: string): string {
  const charset = charsetOf(contentType);
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/**
 * HTTP(S) fetcher that enforces the network policy at connection time (via a validating DNS lookup),
 * re-validates every redirect hop, bounds response size and supports cancellation.
 */
export class SafeFetcher {
  private readonly httpAgent: http.Agent;
  private readonly httpsAgent: https.Agent;

  constructor(
    private readonly policy: NetworkPolicy,
    private readonly defaults: { userAgent: string; timeout: number; maxBytes: number; maxRedirects: number },
  ) {
    const lookup = policy.createLookup();
    this.httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16, lookup });
    this.httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16, lookup });
  }

  async fetch(input: string, options: FetchOptions = {}): Promise<FetchResult> {
    const started = Date.now();
    const maxRedirects = options.maxRedirects ?? this.defaults.maxRedirects;
    const redirects: string[] = [];
    let url = input;
    for (let hop = 0; ; hop++) {
      const decision = this.policy.checkUrl(url);
      if (!decision.allowed)
        throw new SecurityError(`Blocked by network policy: ${decision.reason ?? 'not permitted'}`, { details: { url: redactUrl(url), hop } });
      const res = await this.request(url, options);
      if ([301, 302, 303, 307, 308].includes(res.status) && res.location) {
        res.stream.resume();
        if (hop >= maxRedirects) throw new CrawlError(`Too many redirects (> ${maxRedirects})`, { details: { url: redactUrl(input), redirects } });
        redirects.push(url);
        url = new URL(res.location, url).toString();
        continue;
      }
      const maxBytes = options.maxBytes ?? this.defaults.maxBytes;
      const { buffer, truncated } = await this.readBody(res.stream, maxBytes, options.signal);
      const contentType = res.headers['content-type'] ?? '';
      return {
        requestedUrl: input,
        url,
        status: res.status,
        headers: res.headers,
        contentType,
        body: options.method === 'HEAD' ? '' : decode(buffer, contentType),
        bytes: buffer.byteLength,
        truncated,
        redirects,
        durationMs: Date.now() - started,
        fetchedAt: new Date().toISOString(),
      };
    }
  }

  private request(url: string, options: FetchOptions): Promise<{ status: number; headers: Record<string, string>; location: string | null; stream: Readable }> {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const isHttps = u.protocol === 'https:';
      const timeout = options.timeout ?? this.defaults.timeout;
      const req = (isHttps ? https : http).request(
        {
          protocol: u.protocol,
          hostname: u.hostname.replace(/^\[|\]$/g, ''),
          port: u.port || (isHttps ? 443 : 80),
          path: `${u.pathname}${u.search}`,
          method: options.method ?? 'GET',
          agent: isHttps ? this.httpsAgent : this.httpAgent,
          headers: {
            'User-Agent': this.defaults.userAgent,
            Accept: options.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5',
            'Accept-Encoding': 'gzip, deflate, br',
            'Accept-Language': 'en;q=0.9,*;q=0.5',
            ...(options.headers ?? {}),
          },
          timeout,
        },
        (res: IncomingMessage) => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
          let stream: Readable = res;
          const enc = (headers['content-encoding'] ?? '').toLowerCase();
          if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(createGunzip());
          else if (enc === 'br') stream = res.pipe(createBrotliDecompress());
          else if (enc === 'deflate') stream = res.pipe(createInflate());
          resolve({ status: res.statusCode ?? 0, headers, location: headers.location ?? null, stream });
        },
      );
      const onAbort = () => req.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      options.signal?.addEventListener('abort', onAbort, { once: true });
      req.on('timeout', () => req.destroy(new TimeoutError(`Request to ${redactUrl(url)} timed out after ${timeout}ms`)));
      req.on('error', (error: Error) => {
        options.signal?.removeEventListener('abort', onAbort);
        if (error instanceof SecurityError || error instanceof TimeoutError) reject(error);
        else if (error.name === 'AbortError') reject(error);
        else
          reject(
            new CrawlError(`Request to ${redactUrl(url)} failed: ${error.message}`, {
              cause: error,
              retryable: /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|ECONNREFUSED/i.test(error.message),
            }),
          );
      });
      req.on('close', () => options.signal?.removeEventListener('abort', onAbort));
      req.end();
    });
  }

  private readBody(stream: Readable, maxBytes: number, signal?: AbortSignal): Promise<{ buffer: Buffer; truncated: boolean }> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      const onAbort = () => stream.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      signal?.addEventListener('abort', onAbort, { once: true });
      stream.on('data', (chunk: Buffer) => {
        if (truncated) return;
        size += chunk.byteLength;
        if (size > maxBytes) {
          truncated = true;
          chunks.push(chunk.subarray(0, chunk.byteLength - (size - maxBytes)));
          stream.destroy();
          resolve({ buffer: Buffer.concat(chunks), truncated });
          return;
        }
        chunks.push(chunk);
      });
      stream.on('end', () => {
        signal?.removeEventListener('abort', onAbort);
        resolve({ buffer: Buffer.concat(chunks), truncated });
      });
      stream.on('error', (error: BashirWebError | Error) => {
        signal?.removeEventListener('abort', onAbort);
        if (truncated) return;
        reject(error);
      });
    });
  }

  destroy(): void {
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
  }
}
