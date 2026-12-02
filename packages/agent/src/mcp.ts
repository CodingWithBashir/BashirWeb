import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { VERSION } from '@bashirweb/core';
import type { ToolRegistry } from './tools.js';

/** MCP protocol revisions this server understands (newest first). */
export const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

type JsonRpcResponse = { jsonrpc: '2.0'; id: string | number | null } & ({ result: unknown } | { error: { code: number; message: string; data?: unknown } });

/**
 * Minimal Model Context Protocol server (JSON-RPC 2.0, newline-delimited stdio transport) exposing a {@link ToolRegistry}.
 * Implements `initialize`, `ping`, `tools/list` and `tools/call`.
 */
export class McpServer {
  private initialized = false;
  private readonly inflight = new Map<string | number, AbortController>();

  constructor(
    private readonly registry: ToolRegistry,
    private readonly info: { name?: string; version?: string; instructions?: string } = {},
  ) {}

  /** Handles one decoded JSON-RPC message; returns the response (or null for notifications). */
  async handle(message: unknown): Promise<JsonRpcResponse | null> {
    const req = message as JsonRpcRequest;
    if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const isNotification = req.id === undefined;
    const id = req.id ?? null;
    const ok = (result: unknown): JsonRpcResponse | null => (isNotification ? null : { jsonrpc: '2.0', id, result });
    const fail = (code: number, msg: string): JsonRpcResponse | null => (isNotification ? null : { jsonrpc: '2.0', id, error: { code, message: msg } });
    switch (req.method) {
      case 'initialize': {
        const requested = String(req.params?.['protocolVersion'] ?? '');
        const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : MCP_PROTOCOL_VERSIONS[0];
        this.initialized = true;
        return ok({
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.info.name ?? 'bashirweb', version: this.info.version ?? VERSION },
          ...(this.info.instructions ? { instructions: this.info.instructions } : {}),
        });
      }
      case 'notifications/initialized':
        return null;
      case 'notifications/cancelled': {
        const target = req.params?.['requestId'] as string | number | undefined;
        if (target !== undefined) this.inflight.get(target)?.abort();
        return null;
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: this.registry.list() });
      case 'tools/call': {
        if (!this.initialized) return fail(-32002, 'Server not initialized');
        const name = req.params?.['name'];
        if (typeof name !== 'string') return fail(-32602, 'Missing tool name');
        if (!this.registry.get(name)) return fail(-32602, `Unknown tool: ${name}`);
        const controller = new AbortController();
        if (id !== null) this.inflight.set(id, controller);
        try {
          const result = await this.registry.call(name, req.params?.['arguments'] ?? {}, { signal: controller.signal });
          const content: Array<Record<string, unknown>> = [{ type: 'text', text: JSON.stringify(result.ok ? result.data : result.error, null, 2) }];
          for (const a of result.attachments ?? []) content.push({ type: 'image', data: a.data, mimeType: a.mimeType });
          return ok({ content, structuredContent: { ...result, attachments: undefined }, isError: !result.ok });
        } finally {
          if (id !== null) this.inflight.delete(id);
        }
      }
      default:
        if (req.method.startsWith('notifications/')) return null;
        return fail(-32601, `Method not found: ${req.method}`);
    }
  }

  /** Serves MCP over newline-delimited JSON on the given streams (stdio by default). Resolves when input ends. */
  async serve(input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
    const rl = createInterface({ input, crlfDelay: Infinity });
    const write = (msg: unknown): void => {
      output.write(`${JSON.stringify(msg)}\n`);
    };
    const pending = new Set<Promise<void>>();
    for await (const line of rl) {
      if (!line.trim()) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      const batch = Array.isArray(msg) ? msg : [msg];
      for (const m of batch) {
        const p = this.handle(m)
          .then((res) => {
            if (res) write(res);
          })
          .catch((error: unknown) =>
            write({ jsonrpc: '2.0', id: (m as JsonRpcRequest)?.id ?? null, error: { code: -32603, message: (error as Error).message } }),
          )
          .finally(() => pending.delete(p));
        pending.add(p);
      }
    }
    await Promise.allSettled([...pending]);
  }
}
