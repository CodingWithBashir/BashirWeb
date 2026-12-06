import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type { IncomingMessage, Server } from 'node:http';
import { authenticate } from './http.js';
import type { JobEvent, JobQueue } from './queue.js';

/** Default WebSocket path for the job-progress stream. */
export const WS_PATH = '/v1/ws';

/** A parsed client-to-server frame on the job-progress stream. */
export interface ClientFrame {
  type: string;
  /** Job id to filter on (for `subscribe`). */
  jobId?: string;
}

/** Shape of the JSON frames the server sends back to a client. */
export interface ServerFrame {
  type: 'hello' | 'event' | 'error' | 'pong';
  event?: JobEvent;
  error?: { name: string; code: string; message: string };
  info?: { server: string; subscribed?: string | null };
}

interface ClientState {
  /** Owner derived from the presented token (or 'local' for token-less loopback servers). */
  owner: string;
  /** Optional job id filter; when set only matching events are forwarded. */
  jobId?: string;
}

/**
 * Attaches a WebSocket job-progress stream to an HTTP server.
 *
 * Clients connect to {@link WS_PATH} and authenticate with a bearer token via the
 * `Sec-WebSocket-Protocol` header (browser WebSocket APIs set this via the
 * `protocols` constructor option, since they cannot set custom headers). Tokens
 * are never accepted via the `?token=` query parameter. Clients then receive live
 * {@link import('./queue.js').JobEvent} frames for job lifecycle changes. A client
 * can optionally filter to a single job via a `subscribe` frame.
 */
export class JobProgressStream {
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<WebSocket, ClientState>();
  private readonly unsubscribe: () => void;

  constructor(
    server: Server,
    private readonly options: {
      /** Server-side bearer tokens for authentication. */
      tokens: string[];
      logger?: { debug?: (msg: string, fields?: Record<string, unknown>) => void };
    },
    queue: JobQueue,
  ) {
    this.unsubscribe = queue.subscribe((event) => this.onEvent(event));
    this.wss = new WebSocketServer({ server, path: WS_PATH, maxPayload: 1024 * 1024 });
    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });
    this.wss.on('error', (err: Error) => {
      this.options.logger?.debug?.('websocket server error', { error: err.message });
    });
  }

  /** Number of currently connected clients. */
  get clientCount(): number {
    return this.clients.size;
  }

  /** Closes all connections and stops the server. */
  async close(): Promise<void> {
    this.unsubscribe();
    for (const ws of this.clients.keys()) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }

  private onEvent(event: JobEvent): void {
    for (const [ws, state] of this.clients) {
      if (state.jobId && state.jobId !== event.jobId) continue;
      // A token-less (loopback) server sends to everyone; a token-bearing server
      // only streams the owner's own jobs.
      if (this.options.tokens.length > 0 && event.owner !== state.owner) continue;
      this.send(ws, { type: 'event', event });
    }
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const tokens = this.options.tokens;
    let owner = 'local';

    if (tokens.length > 0) {
      // Browser WebSocket APIs cannot set custom headers, but they CAN set
      // Sec-WebSocket-Protocol via the `protocols` constructor option. Accept the
      // bearer token from that header only — never from ?token= query params.
      const protocolHeader = req.headers['sec-websocket-protocol'];
      const protocols: string[] = Array.isArray(protocolHeader) ? protocolHeader : protocolHeader ? [protocolHeader] : [];
      const bearer = protocols.find((p) => p.startsWith('bearer.'));
      const presented = bearer ? authenticate(`Bearer ${bearer.slice(7)}`, tokens) : null;
      if (!presented) {
        this.send(ws, { type: 'error', error: { name: 'Unauthorized', code: 'SECURITY', message: 'Missing or invalid bearer token (use Sec-WebSocket-Protocol: bearer.<token>)' } });
        ws.close(4001, 'Unauthorized');
        return;
      }
      owner = presented;
    }

    this.clients.set(ws, { owner });
    this.send(ws, { type: 'hello', info: { server: 'bashirweb' } });

    ws.on('message', (data: RawData, isBinary: boolean) => {
      this.handleMessage(ws, data, isBinary);
    });
    ws.on('close', () => {
      this.clients.delete(ws);
    });
    ws.on('error', () => {
      this.clients.delete(ws);
    });
  }

  private handleMessage(ws: WebSocket, data: RawData, isBinary: boolean): void {
    if (isBinary) {
      this.send(ws, { type: 'error', error: { name: 'ValidationError', code: 'VALIDATION', message: 'Binary frames are not supported' } });
      return;
    }
    let frame: ClientFrame;
    try {
      const parsed = JSON.parse(data.toString()) as unknown;
      if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
      frame = parsed as ClientFrame;
      if (typeof frame.type !== 'string') throw new Error('missing type');
    } catch {
      this.send(ws, { type: 'error', error: { name: 'ValidationError', code: 'VALIDATION', message: 'Invalid JSON frame' } });
      return;
    }

    const state = this.clients.get(ws);
    if (!state) return;

    switch (frame.type) {
      case 'subscribe': {
        if (typeof frame.jobId !== 'string' || frame.jobId.length === 0) {
          this.send(ws, { type: 'error', error: { name: 'ValidationError', code: 'VALIDATION', message: 'subscribe requires a jobId' } });
          return;
        }
        state.jobId = frame.jobId;
        this.send(ws, { type: 'hello', info: { server: 'bashirweb', subscribed: frame.jobId } });
        break;
      }
      case 'unsubscribe': {
        state.jobId = undefined;
        this.send(ws, { type: 'hello', info: { server: 'bashirweb', subscribed: null } });
        break;
      }
      case 'ping': {
        this.send(ws, { type: 'pong' });
        break;
      }
      default: {
        this.send(ws, { type: 'error', error: { name: 'ValidationError', code: 'VALIDATION', message: `Unknown frame type: ${frame.type}` } });
      }
    }
  }

  private send(ws: WebSocket, frame: ServerFrame): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // ignore send failures
    }
  }
}
