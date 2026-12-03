import { ValidationError, serializeError, type SerializedError } from '@bashirweb/core';

/** JSON Schema subset used for tool inputs (object/string/number/integer/boolean/array/enum). */
export interface JsonSchema {
  type?: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: Array<string | number | boolean>;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  /** ECMAScript regular expression the whole string must match (anchor it with ^…$). */
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  default?: unknown;
  oneOf?: JsonSchema[];
}

/** Structured result returned by every agent tool. */
export interface AgentResult<T = unknown> {
  ok: boolean;
  tool: string;
  data: T | null;
  error: SerializedError | null;
  meta: { durationMs: number; [key: string]: unknown };
  /** Optional binary attachments (e.g. screenshots) for transports that support them. */
  attachments?: Array<{ type: 'image'; mimeType: string; data: string }>;
}

export interface ToolContext {
  signal?: AbortSignal;
  /** Identity of the caller (used for isolation in hosted mode). */
  owner?: string | null;
}

export interface ToolOutput<T = unknown> {
  data: T;
  meta?: Record<string, unknown>;
  attachments?: AgentResult['attachments'];
}

/** Public description of a tool (as listed by `tools/list` and `GET /v1/tools`). */
export type ToolInfo = Pick<AgentTool, 'name' | 'description' | 'inputSchema' | 'annotations'>;

export interface AgentTool<A = Record<string, unknown>, T = unknown> {
  name: string;
  description: string;
  inputSchema: JsonSchema & { type: 'object' };
  /** Hints for clients (MCP annotations). */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  handler(args: A, ctx: ToolContext): Promise<ToolOutput<T>>;
}

export function defineTool<A = Record<string, unknown>, T = unknown>(tool: AgentTool<A, T>): AgentTool<A, T> {
  return tool;
}

/** Validates a value against the supported JSON Schema subset; returns issues with paths. */
export function validateJsonSchema(schema: JsonSchema, value: unknown, path = ''): string[] {
  const issues: string[] = [];
  const at = path || '(root)';
  if (schema.oneOf) {
    const ok = schema.oneOf.some((s) => validateJsonSchema(s, value, path).length === 0);
    if (!ok) issues.push(`${at}: does not match any allowed shape`);
    return issues;
  }
  if (schema.enum && !schema.enum.includes(value as never)) {
    issues.push(`${at}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}`);
    return issues;
  }
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return [`${at}: must be an object`];
      const obj = value as Record<string, unknown>;
      for (const r of schema.required ?? []) if (obj[r] === undefined) issues.push(`${path ? `${path}.` : ''}${r}: is required`);
      for (const [k, v] of Object.entries(obj)) {
        const sub = schema.properties?.[k];
        if (!sub) {
          if (schema.additionalProperties === false) issues.push(`${path ? `${path}.` : ''}${k}: unknown property`);
          continue;
        }
        if (v !== undefined) issues.push(...validateJsonSchema(sub, v, path ? `${path}.${k}` : k));
      }
      break;
    }
    case 'string':
      if (typeof value !== 'string') return [`${at}: must be a string`];
      if (schema.minLength !== undefined && value.length < schema.minLength) issues.push(`${at}: must be at least ${schema.minLength} characters`);
      if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) issues.push(`${at}: must match ${schema.pattern}`);
      if (schema.maxLength !== undefined && value.length > schema.maxLength) issues.push(`${at}: must be at most ${schema.maxLength} characters`);
      break;
    case 'number':
    case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value)))
        return [`${at}: must be ${schema.type === 'integer' ? 'an integer' : 'a number'}`];
      if (schema.minimum !== undefined && value < schema.minimum) issues.push(`${at}: must be >= ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) issues.push(`${at}: must be <= ${schema.maximum}`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return [`${at}: must be a boolean`];
      break;
    case 'array':
      if (!Array.isArray(value)) return [`${at}: must be an array`];
      if (schema.minItems !== undefined && value.length < schema.minItems) issues.push(`${at}: at least ${schema.minItems} items`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) issues.push(`${at}: at most ${schema.maxItems} items`);
      if (schema.items) value.forEach((v, i) => issues.push(...validateJsonSchema(schema.items!, v, `${path}[${i}]`)));
      break;
    default:
      break;
  }
  return issues;
}

/** Registry of agent tools that executes calls and always returns structured {@link AgentResult}s. */
export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool<never, unknown>>();

  // `any` is required here: tool argument types are contravariant, so typed tools are not assignable to AgentTool<unknown>.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  register(...tools: Array<AgentTool<never, unknown> | AgentTool<any, any>>): this {
    for (const t of tools) {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(t.name)) throw new ValidationError(`Invalid tool name: ${t.name}`);
      if (this.tools.has(t.name)) throw new ValidationError(`Tool already registered: ${t.name}`);
      this.tools.set(t.name, t as AgentTool<never, unknown>);
    }
    return this;
  }

  get(name: string): AgentTool<never, unknown> | undefined {
    return this.tools.get(name);
  }

  list(): ToolInfo[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      ...(t.annotations ? { annotations: t.annotations } : {}),
    }));
  }

  /** Calls a tool. Never throws for tool failures — errors are returned in the result. */
  async call(name: string, args: unknown, ctx: ToolContext = {}): Promise<AgentResult> {
    const started = Date.now();
    const tool = this.tools.get(name);
    if (!tool) return { ok: false, tool: name, data: null, error: serializeError(new ValidationError(`Unknown tool: ${name}`)), meta: { durationMs: 0 } };
    const input = args ?? {};
    const issues = validateJsonSchema(tool.inputSchema, input);
    if (issues.length)
      return {
        ok: false,
        tool: name,
        data: null,
        error: serializeError(new ValidationError(`Invalid arguments: ${issues.join('; ')}`, { details: { issues } })),
        meta: { durationMs: Date.now() - started },
      };
    try {
      const out = await tool.handler(input as never, ctx);
      return {
        ok: true,
        tool: name,
        data: out.data,
        error: null,
        meta: { ...(out.meta ?? {}), durationMs: Date.now() - started },
        ...(out.attachments ? { attachments: out.attachments } : {}),
      };
    } catch (error) {
      return { ok: false, tool: name, data: null, error: serializeError(error), meta: { durationMs: Date.now() - started } };
    }
  }
}
