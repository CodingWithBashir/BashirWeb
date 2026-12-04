import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { VERSION } from '@bashirweb/core';
import type {
  ResourceRegistry,
  PromptRegistry,
  ToolRegistry,
} from './tools.js';

/** MCP protocol revisions this server understands (newest first). */
export const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

type JsonRpcResponse = { jsonrpc: '2.0'; id: string | number | null } & ({ result: unknown } | { error: { code: number; message: string; data?: unknown } });

/** Options for constructing an {@link McpServer}. */
export interface McpServerOptions {
  name?: string;
  version?: string;
  instructions?: string;
  /** Resource registry (optional). */
  resources?: ResourceRegistry;
  /** Prompt registry (optional). */
  prompts?: PromptRegistry;
  /**
   * Auth token required for `tools/call`, `resources/read` and `prompts/get`.
   * When set, clients must pass it via `params.authToken`. When omitted, all
   * methods are permitted (the default, matching the pre-auth behaviour).
   */
  authToken?: string;
}

/**
 * Minimal Model Context Protocol server (JSON-RPC 2.0, newline-delimited stdio transport)
 * exposing a {@link ToolRegistry}, and optionally a {@link ResourceRegistry} and
 * {@link PromptRegistry}. Implements `initialize`, `ping`, `tools/list`, `tools/call`,
 * `resources/list`, `resources/read`, `prompts/list` and `prompts/get`.
 */
export class McpServer {
  private initialized = false;
  private readonly inflight = new Map<string | number, AbortController>();
  private readonly resources?: ResourceRegistry;
  private readonly prompts?: PromptRegistry;
  private readonly authToken?: string;

  constructor(
    private readonly registry: ToolRegistry,
    private readonly info: McpServerOptions = {},
  ) {
    this.resources = info.resources;
    this.prompts = info.prompts;
    this.authToken = info.authToken;
  }

  /** Returns true when the request carries a valid auth token (or auth is disabled). */
  private authorized(req: JsonRpcRequest): boolean {
    if (!this.authToken) return true;
    const token = req.params?.['authToken'];
    return typeof token === 'string' && token === this.authToken;
  }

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
        const capabilities: Record<string, unknown> = { tools: { listChanged: false } };
        if (this.resources) capabilities.resources = { listChanged: false };
        if (this.prompts) capabilities.prompts = { listChanged: false };
        return ok({
          protocolVersion,
          capabilities,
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
        if (!this.authorized(req)) return fail(-32001, 'Unauthorized: missing or invalid auth token');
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
      case 'resources/list': {
        if (!this.initialized) return fail(-32002, 'Server not initialized');
        if (!this.resources) return fail(-32601, 'Method not found: resources/list');
        return ok({ resources: this.resources.list() });
      }
      case 'resources/read': {
        if (!this.initialized) return fail(-32002, 'Server not initialized');
        if (!this.authorized(req)) return fail(-32001, 'Unauthorized: missing or invalid auth token');
        if (!this.resources) return fail(-32601, 'Method not found: resources/read');
        const uri = req.params?.['uri'];
        if (typeof uri !== 'string') return fail(-32602, 'Missing resource uri');
        const content = await this.resources.read(uri);
        if (!content) return fail(-32602, `Unknown resource: ${uri}`);
        return ok({ contents: [content] });
      }
      case 'prompts/list': {
        if (!this.initialized) return fail(-32002, 'Server not initialized');
        if (!this.prompts) return fail(-32601, 'Method not found: prompts/list');
        return ok({ prompts: this.prompts.list() });
      }
      case 'prompts/get': {
        if (!this.initialized) return fail(-32002, 'Server not initialized');
        if (!this.authorized(req)) return fail(-32001, 'Unauthorized: missing or invalid auth token');
        if (!this.prompts) return fail(-32601, 'Method not found: prompts/get');
        const name = req.params?.['name'];
        if (typeof name !== 'string') return fail(-32602, 'Missing prompt name');
        const args = (req.params?.['arguments'] as Record<string, string> | undefined) ?? {};
        const messages = await this.prompts.getPrompt(name, args);
        if (!messages) return fail(-32602, `Unknown prompt: ${name}`);
        return ok({ messages });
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
