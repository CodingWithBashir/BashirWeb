import { randomBytes, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net, { type AddressInfo, type Socket } from 'node:net';
import { type Logger, SecurityError, silentLogger } from '@dream_engine/core';
import type { NetworkPolicy } from './network-policy.js';

export interface EgressProxyOptions {
  policy: NetworkPolicy;
  /** Host to bind (default 127.0.0.1). */
  host?: string;
  /** Port to bind (default 0 = random). */
  port?: number;
  /** Require proxy credentials (random by default) so other local processes cannot use the proxy. */
  requireAuth?: boolean;
  /** Called when a connection is blocked. */
  onBlocked?: (event: BlockedConnection) => void;
  logger?: Logger;
}

export interface BlockedConnection {
  time: string;
  method: string;
  target: string;
  reason: string;
}

/**
 * A local HTTP/HTTPS forward proxy that enforces a NetworkPolicy at connection time.
 *
 * Browsers are launched with this proxy so that every request — including redirects, subresources,
 * WebSockets and requests made by page scripts — is validated against the policy using the exact
 * IP address the proxy connects to. This defeats DNS rebinding and redirect-based SSRF.
 */
export class EgressProxy {
  private server: http.Server | undefined;
  private readonly sockets = new Set<Socket>();
  private readonly logger: Logger;
  readonly username = 'bw';
  readonly password = randomBytes(18).toString('base64url');
  readonly blocked: BlockedConnection[] = [];

  constructor(private readonly options: EgressProxyOptions) {
    this.logger = options.logger ?? silentLogger;
  }

  get url(): string {
    const addr = this.server?.address() as AddressInfo | null | undefined;
    if (!addr) throw new Error('Egress proxy is not running');
    return `http://${addr.address.includes(':') ? `[${addr.address}]` : addr.address}:${addr.port}`;
  }

  /** Playwright-compatible proxy settings. `bypass: "<-loopback>"` forces loopback traffic through the proxy too. */
  get playwrightProxy(): { server: string; bypass: string; username?: string; password?: string } {
    const p: { server: string; bypass: string; username?: string; password?: string } = { server: this.url, bypass: '<-loopback>' };
    if (this.options.requireAuth) {
      p.username = this.username;
      p.password = this.password;
    }
    return p;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = http.createServer((req, res) => void this.handleRequest(req, res));
    server.on('connect', (req: IncomingMessage, socket: Socket, head: Buffer) => this.handleConnect(req, socket, head));
    server.on('connection', (socket: Socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    server.on('clientError', (_err, socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port ?? 0, this.options.host ?? '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private authorized(req: IncomingMessage): boolean {
    if (!this.options.requireAuth) return true;
    const header = req.headers['proxy-authorization'];
    if (typeof header !== 'string' || !header.startsWith('Basic ')) return false;
    const expected = Buffer.from(`${this.username}:${this.password}`);
    const actual = Buffer.from(Buffer.from(header.slice(6), 'base64').toString());
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  private recordBlocked(method: string, target: string, reason: string): void {
    const event = { time: new Date().toISOString(), method, target, reason };
    this.blocked.push(event);
    if (this.blocked.length > 500) this.blocked.shift();
    this.logger.warn('egress blocked', event);
    this.options.onBlocked?.(event);
  }

  private handleConnect(req: IncomingMessage, client: Socket, head: Buffer): void {
    const target = req.url ?? '';
    if (!this.authorized(req)) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="bashirweb"\r\n\r\n');
      return;
    }
    const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target);
    if (!match) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const host = match[1] ?? '';
    const port = Number(match[2]);
    const upstream = net.connect({ host, port, lookup: this.options.policy.createLookup() });
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.once('error', (error) => {
      if (error instanceof SecurityError) {
        this.recordBlocked('CONNECT', target, error.message);
        client.end(`HTTP/1.1 403 Forbidden\r\nX-BashirWeb-Blocked: 1\r\nContent-Type: text/plain\r\n\r\n${error.message}`);
      } else {
        client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      }
    });
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorized(req)) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="bashirweb"' }).end();
      return;
    }
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      res.writeHead(400).end('Bad Request');
      return;
    }
    const staticDecision = this.options.policy.checkUrl(target.toString());
    if (!staticDecision.allowed) {
      this.recordBlocked(req.method ?? 'GET', target.toString(), staticDecision.reason ?? 'blocked');
      res.writeHead(403, { 'Content-Type': 'text/plain', 'X-BashirWeb-Blocked': '1' }).end(`Blocked by network policy: ${staticDecision.reason ?? ''}`);
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    const upstream = http.request(
      {
        protocol: 'http:',
        hostname: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port || 80,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
        lookup: this.options.policy.createLookup(),
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    upstream.on('error', (error) => {
      if (error instanceof SecurityError) {
        this.recordBlocked(req.method ?? 'GET', target.toString(), error.message);
        if (!res.headersSent) res.writeHead(403, { 'Content-Type': 'text/plain', 'X-BashirWeb-Blocked': '1' });
        res.end(error.message);
      } else {
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('Bad Gateway');
      }
    });
    req.pipe(upstream);
  }
}
