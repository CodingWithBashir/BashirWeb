/**
 * Minimal runtime schema validator used for configuration and public input validation.
 * It reports every problem with a JSON path and rejects unknown keys instead of silently ignoring them.
 */

export interface SchemaIssue {
  path: string;
  message: string;
}

export interface Schema<T> {
  readonly kind: string;
  readonly optional: boolean;
  readonly description?: string;
  validate(value: unknown, path: string, issues: SchemaIssue[]): T;
  /** JSON-schema representation (for MCP tool definitions and docs). */
  toJSONSchema(): Record<string, unknown>;
}

type Infer<S> = S extends Schema<infer T> ? T : never;

abstract class BaseSchema<T> implements Schema<T> {
  abstract readonly kind: string;
  optional = false;
  description?: string;
  abstract validate(value: unknown, path: string, issues: SchemaIssue[]): T;
  abstract toJSONSchema(): Record<string, unknown>;

  describe(description: string): this {
    this.description = description;
    return this;
  }

  withDescription(schema: Record<string, unknown>): Record<string, unknown> {
    return this.description ? { ...schema, description: this.description } : schema;
  }
}

class OptionalSchema<T> extends BaseSchema<T | undefined> {
  readonly kind: string;
  constructor(readonly inner: Schema<T>) {
    super();
    this.kind = inner.kind;
    this.optional = true;
    if (inner.description) this.description = inner.description;
  }
  validate(value: unknown, path: string, issues: SchemaIssue[]): T | undefined {
    if (value === undefined) return undefined;
    return this.inner.validate(value, path, issues);
  }
  toJSONSchema(): Record<string, unknown> {
    return this.withDescription(this.inner.toJSONSchema());
  }
}

class StringSchema<T extends string = string> extends BaseSchema<T> {
  readonly kind = 'string';
  constructor(readonly opts: { enum?: readonly T[]; min?: number; max?: number; pattern?: RegExp; url?: boolean } = {}) {
    super();
  }
  validate(value: unknown, path: string, issues: SchemaIssue[]): T {
    if (typeof value !== 'string') {
      issues.push({ path, message: `expected string, received ${describeType(value)}` });
      return value as T;
    }
    if (this.opts.enum && !this.opts.enum.includes(value as T)) {
      issues.push({ path, message: `expected one of ${this.opts.enum.map((e) => JSON.stringify(e)).join(', ')}, received ${JSON.stringify(value)}` });
    }
    if (this.opts.min !== undefined && value.length < this.opts.min) issues.push({ path, message: `must be at least ${this.opts.min} characters` });
    if (this.opts.max !== undefined && value.length > this.opts.max) issues.push({ path, message: `must be at most ${this.opts.max} characters` });
    if (this.opts.pattern && !this.opts.pattern.test(value)) issues.push({ path, message: `does not match ${this.opts.pattern}` });
    if (this.opts.url) {
      try {
        const u = new URL(value);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') issues.push({ path, message: 'must be an http(s) URL' });
      } catch {
        issues.push({ path, message: 'must be a valid URL' });
      }
    }
    return value as T;
  }
  toJSONSchema(): Record<string, unknown> {
    const s: Record<string, unknown> = { type: 'string' };
    if (this.opts.enum) s.enum = [...this.opts.enum];
    if (this.opts.min !== undefined) s.minLength = this.opts.min;
    if (this.opts.max !== undefined) s.maxLength = this.opts.max;
    if (this.opts.url) s.format = 'uri';
    return this.withDescription(s);
  }
}

class NumberSchema extends BaseSchema<number> {
  readonly kind = 'number';
  constructor(readonly opts: { min?: number; max?: number; int?: boolean } = {}) {
    super();
  }
  validate(value: unknown, path: string, issues: SchemaIssue[]): number {
    if (typeof value !== 'number' || Number.isNaN(value)) {
      issues.push({ path, message: `expected number, received ${describeType(value)}` });
      return value as number;
    }
    if (this.opts.int && !Number.isInteger(value)) issues.push({ path, message: 'must be an integer' });
    if (this.opts.min !== undefined && value < this.opts.min) issues.push({ path, message: `must be >= ${this.opts.min}` });
    if (this.opts.max !== undefined && value > this.opts.max) issues.push({ path, message: `must be <= ${this.opts.max}` });
    return value;
  }
  toJSONSchema(): Record<string, unknown> {
    const s: Record<string, unknown> = { type: this.opts.int ? 'integer' : 'number' };
    if (this.opts.min !== undefined) s.minimum = this.opts.min;
    if (this.opts.max !== undefined) s.maximum = this.opts.max;
    return this.withDescription(s);
  }
}

class BooleanSchema extends BaseSchema<boolean> {
  readonly kind = 'boolean';
  validate(value: unknown, path: string, issues: SchemaIssue[]): boolean {
    if (typeof value !== 'boolean') issues.push({ path, message: `expected boolean, received ${describeType(value)}` });
    return value as boolean;
  }
  toJSONSchema(): Record<string, unknown> {
    return this.withDescription({ type: 'boolean' });
  }
}

class AnySchema extends BaseSchema<unknown> {
  readonly kind = 'any';
  validate(value: unknown): unknown {
    return value;
  }
  toJSONSchema(): Record<string, unknown> {
    return this.withDescription({});
  }
}

class ArraySchema<T> extends BaseSchema<T[]> {
  readonly kind = 'array';
  constructor(
    readonly item: Schema<T>,
    readonly opts: { min?: number; max?: number } = {},
  ) {
    super();
  }
  validate(value: unknown, path: string, issues: SchemaIssue[]): T[] {
    if (!Array.isArray(value)) {
      issues.push({ path, message: `expected array, received ${describeType(value)}` });
      return value as T[];
    }
    if (this.opts.min !== undefined && value.length < this.opts.min) issues.push({ path, message: `must contain at least ${this.opts.min} items` });
    if (this.opts.max !== undefined && value.length > this.opts.max) issues.push({ path, message: `must contain at most ${this.opts.max} items` });
    return value.map((v, i) => this.item.validate(v, `${path}[${i}]`, issues));
  }
  toJSONSchema(): Record<string, unknown> {
    const s: Record<string, unknown> = { type: 'array', items: this.item.toJSONSchema() };
    if (this.opts.min !== undefined) s.minItems = this.opts.min;
    if (this.opts.max !== undefined) s.maxItems = this.opts.max;
    return this.withDescription(s);
  }
}

class RecordSchema<T> extends BaseSchema<Record<string, T>> {
  readonly kind = 'record';
  constructor(readonly value: Schema<T>) {
    super();
  }
  validate(input: unknown, path: string, issues: SchemaIssue[]): Record<string, T> {
    if (!isPlainObject(input)) {
      issues.push({ path, message: `expected object, received ${describeType(input)}` });
      return input as Record<string, T>;
    }
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(input)) out[k] = this.value.validate(v, `${path}.${k}`, issues);
    return out;
  }
  toJSONSchema(): Record<string, unknown> {
    return this.withDescription({ type: 'object', additionalProperties: this.value.toJSONSchema() });
  }
}

type Shape = Record<string, Schema<unknown>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: undefined extends Infer<S[K]> ? K : never }[keyof S];
type ObjectOutput<S extends Shape> = { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & {
  [K in OptionalKeys<S>]?: Infer<S[K]>;
};

class ObjectSchema<S extends Shape> extends BaseSchema<ObjectOutput<S>> {
  readonly kind = 'object';
  constructor(
    readonly shape: S,
    readonly opts: { allowUnknown?: boolean } = {},
  ) {
    super();
  }
  validate(value: unknown, path: string, issues: SchemaIssue[]): ObjectOutput<S> {
    if (!isPlainObject(value)) {
      issues.push({ path, message: `expected object, received ${describeType(value)}` });
      return value as ObjectOutput<S>;
    }
    const out: Record<string, unknown> = {};
    for (const [key, schema] of Object.entries(this.shape)) {
      const v = value[key];
      if (v === undefined) {
        if (!schema.optional) issues.push({ path: join(path, key), message: 'is required' });
        continue;
      }
      out[key] = schema.validate(v, join(path, key), issues);
    }
    for (const key of Object.keys(value)) {
      if (!(key in this.shape)) {
        if (this.opts.allowUnknown) out[key] = value[key];
        else issues.push({ path: join(path, key), message: 'is not a recognised option' });
      }
    }
    return out as ObjectOutput<S>;
  }
  toJSONSchema(): Record<string, unknown> {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [key, schema] of Object.entries(this.shape)) {
      properties[key] = schema.toJSONSchema();
      if (!schema.optional) required.push(key);
    }
    const s: Record<string, unknown> = { type: 'object', properties, additionalProperties: Boolean(this.opts.allowUnknown) };
    if (required.length) s.required = required;
    return this.withDescription(s);
  }
}

class UnionSchema<T> extends BaseSchema<T> {
  readonly kind = 'union';
  constructor(readonly options: Schema<T>[]) {
    super();
  }
  validate(value: unknown, path: string, issues: SchemaIssue[]): T {
    for (const option of this.options) {
      const local: SchemaIssue[] = [];
      const out = option.validate(value, path, local);
      if (!local.length) return out;
    }
    issues.push({ path, message: `did not match any allowed type (${this.options.map((o) => o.kind).join(' | ')})` });
    return value as T;
  }
  toJSONSchema(): Record<string, unknown> {
    return this.withDescription({ anyOf: this.options.map((o) => o.toJSONSchema()) });
  }
}

export const s = {
  string: <T extends string = string>(opts?: { enum?: readonly T[]; min?: number; max?: number; pattern?: RegExp; url?: boolean }) => new StringSchema<T>(opts),
  enum: <const T extends string>(values: readonly T[]) => new StringSchema<T>({ enum: values }),
  number: (opts?: { min?: number; max?: number; int?: boolean }) => new NumberSchema(opts),
  int: (opts?: { min?: number; max?: number }) => new NumberSchema({ ...opts, int: true }),
  boolean: () => new BooleanSchema(),
  any: () => new AnySchema(),
  array: <T>(item: Schema<T>, opts?: { min?: number; max?: number }) => new ArraySchema<T>(item, opts),
  record: <T>(value: Schema<T>) => new RecordSchema<T>(value),
  object: <S extends Shape>(shape: S, opts?: { allowUnknown?: boolean }) => new ObjectSchema<S>(shape, opts),
  union: <T>(...options: Schema<T>[]) => new UnionSchema<T>(options),
  optional: <T>(schema: Schema<T>) => new OptionalSchema<T>(schema),
};

export type { Infer };

/** Validates a value and returns `{ value, issues }`. */
export function validateSchema<T>(schema: Schema<T>, value: unknown, rootPath = ''): { value: T; issues: SchemaIssue[] } {
  const issues: SchemaIssue[] = [];
  const out = schema.validate(value, rootPath, issues);
  return { value: out, issues };
}

/** Formats issues as a bullet list. */
export function formatIssues(issues: SchemaIssue[]): string {
  return issues.map((i) => `  - ${i.path || '(root)'} ${i.message}`).join('\n');
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function join(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}
