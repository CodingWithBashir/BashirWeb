import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigurationError } from './errors.js';
import { formatIssues, isPlainObject, s, validateSchema, type Infer } from './schema.js';

const searchSourceSchema = s.object({
  type: s.enum(['searxng', 'custom'] as const).describe('Adapter type.'),
  name: s.string({ min: 1 }).describe('Unique source name used for attribution.'),
  url: s.optional(s.string({ url: true })).describe('Base URL of the search interface (required for searxng).'),
  enabled: s.optional(s.boolean()),
  timeout: s.optional(s.int({ min: 100, max: 120_000 })),
  weight: s.optional(s.number({ min: 0, max: 10 })).describe('Score multiplier in hybrid mode.'),
  minInterval: s.optional(s.int({ min: 0, max: 600_000 })).describe('Minimum ms between requests (rate limit).'),
});

/** Schema for the complete, resolved configuration. */
export const configSchema = s.object({
  runtime: s.object({
    mode: s.enum(['local', 'remote'] as const),
    endpoint: s.optional(s.string({ url: true })),
    token: s.optional(s.string({ min: 1 })),
    dataDir: s.string({ min: 1 }),
  }),
  browser: s.object({
    engine: s.enum(['chromium', 'firefox', 'webkit'] as const),
    headless: s.boolean(),
    timeout: s.int({ min: 100, max: 600_000 }),
    navigationTimeout: s.int({ min: 100, max: 600_000 }),
    executablePath: s.optional(s.string({ min: 1 })),
    channel: s.optional(s.string({ min: 1 })),
    args: s.array(s.string()),
    viewport: s.object({ width: s.int({ min: 100, max: 10_000 }), height: s.int({ min: 100, max: 10_000 }) }),
    deviceScaleFactor: s.number({ min: 0.5, max: 4 }),
    userAgent: s.optional(s.string({ min: 1 })),
    locale: s.optional(s.string({ min: 2 })),
    slowMo: s.int({ min: 0, max: 10_000 }),
    maxContexts: s.int({ min: 1, max: 1000 }),
    testIdAttribute: s.string({ pattern: /^[A-Za-z_][\w:.-]*$/ }),
  }),
  search: s.object({
    enabled: s.boolean(),
    mode: s.enum(['local', 'sources', 'hybrid', 'live'] as const),
    defaultLimit: s.int({ min: 1, max: 100 }),
    cacheTtl: s.int({ min: 0, max: 30 * 24 * 3600_000 }),
    sources: s.array(searchSourceSchema),
    indexBackend: s.enum(['sqlite', 'postgres'] as const),
    postgresUrl: s.optional(s.string({ min: 1 })),
  }),
  mcp: s.object({
    enabled: s.boolean(),
    /** When set, MCP clients must pass this token via `params.authToken` for tools/call, resources/read and prompts/get. */
    authToken: s.optional(s.string({ min: 1 })),
  }),
  crawler: s.object({
    enabled: s.boolean(),
    maxDepth: s.int({ min: 0, max: 50 }),
    maxPages: s.int({ min: 1, max: 1_000_000 }),
    concurrency: s.int({ min: 1, max: 64 }),
    perDomainDelay: s.int({ min: 0, max: 600_000 }),
    respectRobots: s.boolean(),
    userAgent: s.string({ min: 3 }),
    timeout: s.int({ min: 100, max: 600_000 }),
    retries: s.int({ min: 0, max: 10 }),
    sameSite: s.boolean(),
    maxBytes: s.int({ min: 1024, max: 100 * 1024 * 1024 }),
    useSitemaps: s.boolean(),
  }),
  network: s.object({
    allowPrivateNetwork: s.boolean(),
    allowLocalhost: s.boolean(),
    blockMetadataEndpoints: s.boolean(),
    allowedHosts: s.array(s.string()),
    blockedHosts: s.array(s.string()),
    blockResources: s.array(s.enum(['image', 'media', 'font', 'stylesheet', 'script', 'xhr', 'fetch', 'websocket', 'other'] as const)),
    maxRedirects: s.int({ min: 0, max: 30 }),
  }),
  security: s.object({
    approval: s.object({
      mode: s.enum(['deny', 'prompt', 'allow'] as const),
      guardSelectors: s.boolean(),
      /** Declarative per-site consequential rules (R8 policy engine). */
      sites: s.array(
        s.object({
          match: s.string({ min: 1 }),
          categories: s.optional(
            s.array(
              s.enum(['purchase', 'financial', 'account-deletion', 'destructive', 'messaging', 'publishing', 'form-submission', 'authentication-change']),
            ),
          ),
          patterns: s.optional(
            s.array(
              s.object({
                category: s.enum([
                  'purchase',
                  'financial',
                  'account-deletion',
                  'destructive',
                  'messaging',
                  'publishing',
                  'form-submission',
                  'authentication-change',
                ]),
                patterns: s.array(s.string({ min: 1 })),
              }),
            ),
          ),
          note: s.optional(s.string({ min: 1 })),
        }),
      ),
      /** Locale codes to enable from the built-in localisation tables. Omit to enable all. */
      localizations: s.optional(s.array(s.string({ min: 2 }))),
    }),
    downloads: s.object({
      enabled: s.boolean(),
      maxBytes: s.int({ min: 1, max: 10 * 1024 * 1024 * 1024 }),
      blockedExtensions: s.array(s.string()),
    }),
    uploads: s.object({ allowedDirs: s.array(s.string()) }),
    outputs: s.object({ allowedDirs: s.array(s.string()) }),
    codeExecution: s.boolean(),
  }),
  artifacts: s.object({
    maxAgeHours: s.number({ min: 0 }),
    maxTotalBytes: s.int({ min: 0 }),
    maxFiles: s.int({ min: 0 }),
  }),
  recovery: s.object({
    enabled: s.boolean(),
    minConfidence: s.number({ min: 0.5, max: 1 }),
    consequentialMinConfidence: s.number({ min: 0.5, max: 1 }),
    maxAttempts: s.int({ min: 0, max: 10 }),
  }),
  sessions: s.object({
    ttl: s.int({ min: 0 }),
    idleTimeout: s.int({ min: 0 }),
    persist: s.boolean(),
    persistRecords: s.boolean(),
  }),
  ai: s.object({
    enabled: s.boolean(),
    provider: s.optional(s.enum(['ollama', 'openai-compatible'] as const)),
    endpoint: s.optional(s.string({ url: true })),
    model: s.optional(s.string({ min: 1 })),
    timeout: s.int({ min: 100, max: 600_000 }),
  }),
  logging: s.object({
    level: s.enum(['debug', 'info', 'warn', 'error', 'silent'] as const),
    format: s.enum(['pretty', 'json'] as const),
  }),
  server: s.object({
    host: s.string({ min: 1 }),
    port: s.int({ min: 0, max: 65535 }),
    tokens: s.array(s.string({ min: 16 })),
    rateLimit: s.object({ windowMs: s.int({ min: 100 }), max: s.int({ min: 1 }) }),
    maxSessionsPerToken: s.int({ min: 1, max: 1000 }),
    workerConcurrency: s.int({ min: 1, max: 256 }),
    maxJobsPerToken: s.int({ min: 1, max: 10_000 }),
    allowPrivateNetwork: s.boolean(),
    corsOrigins: s.array(s.string()),
    dashboard: s.boolean(),
  }),
  test: s.object({
    testDir: s.string({ min: 1 }),
    testMatch: s.array(s.string({ min: 1 })),
    testIgnore: s.array(s.string({ min: 1 })),
    timeout: s.int({ min: 0, max: 600_000 }),
    expectTimeout: s.int({ min: 0, max: 600_000 }),
    retries: s.int({ min: 0, max: 100 }),
    workers: s.int({ min: 1, max: 256 }),
    fullyParallel: s.boolean(),
    forbidOnly: s.boolean(),
    projects: s.array(
      s.object({
        name: s.string({ min: 1 }),
        use: s.record(s.any()),
        testDir: s.optional(s.string({ min: 1 })),
        testMatch: s.optional(s.array(s.string({ min: 1 }))),
        grep: s.optional(s.string({ min: 1 })),
      }),
    ),
    browsers: s.array(s.enum(['chromium', 'firefox', 'webkit'])),
    devices: s.array(s.string({ min: 1 })),
    baseURL: s.optional(s.string({ url: true })),
    outputDir: s.string({ min: 1 }),
    reporter: s.string({
      pattern: /^(list|dot|json|html|junit|terminal)(,(list|dot|json|html|junit|terminal))*$/,
    }),
    globalSetup: s.optional(s.string({ min: 1 })),
    globalTeardown: s.optional(s.string({ min: 1 })),
    webServer: s.optional(
      s.object({
        command: s.string({ min: 1 }),
        url: s.string({ url: true }),
        timeout: s.optional(s.int({ min: 1000, max: 600_000 })),
        reuseExistingServer: s.optional(s.boolean()),
        cwd: s.optional(s.string({ min: 1 })),
      }),
    ),
    storageState: s.optional(s.string({ min: 1 })),
    tags: s.array(s.string({ min: 1 })),
    env: s.record(s.string()),
    trace: s.enum(['off', 'on', 'retain-on-failure']),
    screenshot: s.enum(['off', 'on', 'only-on-failure']),
    video: s.enum(['off', 'on', 'retain-on-failure']),
    use: s.record(s.any()),
  }),
});

/** Fully-resolved BashirWeb configuration. */
export type BashirWebConfig = Infer<typeof configSchema>;
export type SearchSourceConfig = Infer<typeof searchSourceSchema>;

type DeepPartial<T> = T extends readonly (infer U)[] ? U[] : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;
/** User-supplied configuration: every field is optional and merged over defaults. */
export type BashirWebUserConfig = DeepPartial<BashirWebConfig>;

/** Default data directory: `$BASHIRWEB_DATA_DIR` or `<cwd>/.bashirweb`. */
export function defaultDataDir(): string {
  return process.env.BASHIRWEB_DATA_DIR ? resolve(process.env.BASHIRWEB_DATA_DIR) : resolve(process.cwd(), '.bashirweb');
}

/** Returns the documented default configuration. */
export function defaultConfig(): BashirWebConfig {
  return {
    runtime: { mode: 'local', dataDir: defaultDataDir() },
    browser: {
      engine: 'chromium',
      headless: true,
      timeout: 30_000,
      navigationTimeout: 30_000,
      args: [],
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      slowMo: 0,
      maxContexts: 20,
      testIdAttribute: 'data-testid',
    },
    search: { enabled: true, mode: 'hybrid', defaultLimit: 10, cacheTtl: 3600_000, sources: [], indexBackend: 'sqlite' },
    mcp: { enabled: true, authToken: undefined },
    crawler: {
      enabled: true,
      maxDepth: 3,
      maxPages: 100,
      concurrency: 4,
      perDomainDelay: 500,
      respectRobots: true,
      userAgent: 'BashirWebBot/0.1 (+https://github.com/CodingWithBashir/BashirWeb)',
      timeout: 15_000,
      retries: 2,
      sameSite: true,
      maxBytes: 5 * 1024 * 1024,
      useSitemaps: true,
    },
    network: {
      allowPrivateNetwork: true,
      allowLocalhost: true,
      blockMetadataEndpoints: true,
      allowedHosts: [],
      blockedHosts: [],
      blockResources: [],
      maxRedirects: 10,
    },
    security: {
      approval: { mode: 'deny', guardSelectors: false, sites: [] },
      downloads: {
        enabled: true,
        maxBytes: 200 * 1024 * 1024,
        blockedExtensions: [
          '.exe',
          '.msi',
          '.bat',
          '.cmd',
          '.scr',
          '.ps1',
          '.vbs',
          '.jar',
          '.com',
          '.pif',
          '.dll',
          '.app',
          '.dmg',
          '.pkg',
          '.deb',
          '.rpm',
          '.sh',
        ],
      },
      uploads: { allowedDirs: [] },
      outputs: { allowedDirs: [] },
      codeExecution: true,
    },
    artifacts: { maxAgeHours: 0, maxTotalBytes: 0, maxFiles: 0 },
    recovery: { enabled: true, minConfidence: 0.8, consequentialMinConfidence: 0.95, maxAttempts: 2 },
    sessions: { ttl: 0, idleTimeout: 30 * 60_000, persist: true, persistRecords: true },
    ai: { enabled: false, timeout: 60_000 },
    logging: { level: 'warn', format: 'pretty' },
    server: {
      host: '127.0.0.1',
      port: 7070,
      tokens: [],
      rateLimit: { windowMs: 60_000, max: 120 },
      maxSessionsPerToken: 5,
      workerConcurrency: 4,
      maxJobsPerToken: 20,
      allowPrivateNetwork: false,
      corsOrigins: [],
      dashboard: true,
    },
    test: {
      testDir: 'tests',
      testMatch: ['**/*.test.ts', '**/*.spec.ts'],
      testIgnore: [],
      timeout: 30_000,
      expectTimeout: 5_000,
      retries: 0,
      workers: 1,
      fullyParallel: false,
      forbidOnly: false,
      projects: [],
      browsers: ['chromium'],
      devices: [],
      outputDir: 'test-results',
      reporter: 'list',
      globalSetup: undefined,
      globalTeardown: undefined,
      webServer: undefined,
      storageState: undefined,
      tags: [],
      env: {},
      trace: 'off',
      screenshot: 'only-on-failure',
      video: 'off',
      use: {},
    },
  };
}

/** Identity helper that provides type-checking for configuration files. */
export function defineConfig(config: BashirWebUserConfig): BashirWebUserConfig {
  return config;
}

/** Deep-merges plain objects. Arrays and primitives in `override` replace values in `base`. */
export function deepMerge<T>(base: T, override: unknown): T {
  if (override === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(override)) return override as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    out[key] = key in out ? deepMerge(out[key], value) : value;
  }
  return out as T;
}

function parseBool(name: string, value: string): boolean {
  if (/^(1|true|yes|on)$/i.test(value)) return true;
  if (/^(0|false|no|off)$/i.test(value)) return false;
  throw new ConfigurationError(`Environment variable ${name} must be a boolean (true/false), received "${value}"`);
}

function parseIntEnv(name: string, value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n)) throw new ConfigurationError(`Environment variable ${name} must be an integer, received "${value}"`);
  return n;
}

/** Reads configuration overrides from `BASHIRWEB_*` environment variables. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): BashirWebUserConfig {
  const c: Record<string, Record<string, unknown>> = {};
  const set = (section: string, key: string, value: unknown) => {
    c[section] ??= {};
    c[section][key] = value;
  };
  if (env.BASHIRWEB_RUNTIME) set('runtime', 'mode', env.BASHIRWEB_RUNTIME);
  if (env.BASHIRWEB_ENDPOINT) set('runtime', 'endpoint', env.BASHIRWEB_ENDPOINT);
  if (env.BASHIRWEB_TOKEN) set('runtime', 'token', env.BASHIRWEB_TOKEN);
  if (env.BASHIRWEB_DATA_DIR) set('runtime', 'dataDir', resolve(env.BASHIRWEB_DATA_DIR));
  if (env.BASHIRWEB_BROWSER) set('browser', 'engine', env.BASHIRWEB_BROWSER);
  if (env.BASHIRWEB_HEADLESS) set('browser', 'headless', parseBool('BASHIRWEB_HEADLESS', env.BASHIRWEB_HEADLESS));
  if (env.BASHIRWEB_CHROMIUM_PATH) set('browser', 'executablePath', env.BASHIRWEB_CHROMIUM_PATH);
  if (env.BASHIRWEB_TIMEOUT) set('browser', 'timeout', parseIntEnv('BASHIRWEB_TIMEOUT', env.BASHIRWEB_TIMEOUT));
  if (env.BASHIRWEB_SEARCH_MODE) set('search', 'mode', env.BASHIRWEB_SEARCH_MODE);
  if (env.BASHIRWEB_INDEX_BACKEND) set('search', 'indexBackend', env.BASHIRWEB_INDEX_BACKEND);
  if (env.BASHIRWEB_POSTGRES_URL) set('search', 'postgresUrl', env.BASHIRWEB_POSTGRES_URL);
  if (env.BASHIRWEB_MCP_ENABLED) set('mcp', 'enabled', parseBool('BASHIRWEB_MCP_ENABLED', env.BASHIRWEB_MCP_ENABLED));
  if (env.BASHIRWEB_MCP_AUTH_TOKEN) set('mcp', 'authToken', env.BASHIRWEB_MCP_AUTH_TOKEN);
  if (env.BASHIRWEB_SEARXNG_URL) {
    set('search', 'sources', [{ type: 'searxng', name: 'searxng', url: env.BASHIRWEB_SEARXNG_URL, enabled: true }]);
  }
  if (env.BASHIRWEB_LOG_LEVEL) set('logging', 'level', env.BASHIRWEB_LOG_LEVEL);
  if (env.BASHIRWEB_LOG_FORMAT) set('logging', 'format', env.BASHIRWEB_LOG_FORMAT);
  if (env.BASHIRWEB_APPROVAL_MODE) set('security', 'approval', { mode: env.BASHIRWEB_APPROVAL_MODE });
  if (env.BASHIRWEB_ALLOW_PRIVATE_NETWORK)
    set('network', 'allowPrivateNetwork', parseBool('BASHIRWEB_ALLOW_PRIVATE_NETWORK', env.BASHIRWEB_ALLOW_PRIVATE_NETWORK));
  const csv = (v: string) =>
    v
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
  if (env.BASHIRWEB_ALLOWED_HOSTS) set('network', 'allowedHosts', csv(env.BASHIRWEB_ALLOWED_HOSTS));
  if (env.BASHIRWEB_BLOCKED_HOSTS) set('network', 'blockedHosts', csv(env.BASHIRWEB_BLOCKED_HOSTS));
  if (env.BASHIRWEB_SERVER_HOST) set('server', 'host', env.BASHIRWEB_SERVER_HOST);
  if (env.BASHIRWEB_SERVER_PORT) set('server', 'port', parseIntEnv('BASHIRWEB_SERVER_PORT', env.BASHIRWEB_SERVER_PORT));
  if (env.BASHIRWEB_SERVER_TOKENS) set('server', 'tokens', csv(env.BASHIRWEB_SERVER_TOKENS));
  if (env.BASHIRWEB_WORKER_CONCURRENCY) set('server', 'workerConcurrency', parseIntEnv('BASHIRWEB_WORKER_CONCURRENCY', env.BASHIRWEB_WORKER_CONCURRENCY));
  if (env.BASHIRWEB_AI_ENABLED) set('ai', 'enabled', parseBool('BASHIRWEB_AI_ENABLED', env.BASHIRWEB_AI_ENABLED));
  if (env.BASHIRWEB_AI_PROVIDER) set('ai', 'provider', env.BASHIRWEB_AI_PROVIDER);
  if (env.BASHIRWEB_AI_ENDPOINT) set('ai', 'endpoint', env.BASHIRWEB_AI_ENDPOINT);
  if (env.BASHIRWEB_AI_MODEL) set('ai', 'model', env.BASHIRWEB_AI_MODEL);
  if (env.BASHIRWEB_SESSIONS_PERSIST_RECORDS)
    set('sessions', 'persistRecords', parseBool('BASHIRWEB_SESSIONS_PERSIST_RECORDS', env.BASHIRWEB_SESSIONS_PERSIST_RECORDS));
  return c as BashirWebUserConfig;
}

/**
 * Resolves configuration: defaults ← file config ← environment ← programmatic overrides.
 * Throws ConfigurationError listing every invalid or unknown option.
 */
export function resolveConfig(...layers: Array<BashirWebUserConfig | Record<string, unknown> | undefined>): BashirWebConfig {
  let merged: unknown = defaultConfig();
  for (const layer of layers) {
    if (layer === undefined) continue;
    if (!isPlainObject(layer)) throw new ConfigurationError('Configuration must be a plain object');
    merged = deepMerge(merged, layer);
  }
  const { value, issues } = validateSchema(configSchema, merged);
  if (issues.length) {
    throw new ConfigurationError(`Invalid BashirWeb configuration:\n${formatIssues(issues)}`, { details: { issues } });
  }
  if (value.runtime.mode === 'remote' && !value.runtime.endpoint) {
    throw new ConfigurationError('runtime.endpoint is required when runtime.mode is "remote"');
  }
  if (value.ai.enabled) {
    if (!value.ai.provider) throw new ConfigurationError('ai.provider is required when ai.enabled is true ("ollama" or "openai-compatible")');
    if (!value.ai.model) throw new ConfigurationError('ai.model is required when ai.enabled is true');
    if (value.ai.provider === 'openai-compatible' && !value.ai.endpoint)
      throw new ConfigurationError('ai.endpoint is required for provider "openai-compatible"');
  }
  for (const source of value.search.sources) {
    if (source.type === 'searxng' && !source.url) throw new ConfigurationError(`search source "${source.name}" of type searxng requires a url`);
  }
  const names = value.search.sources.map((src) => src.name);
  if (new Set(names).size !== names.length) throw new ConfigurationError('search.sources names must be unique');
  if (value.search.indexBackend === 'postgres') {
    if (!value.search.postgresUrl)
      throw new ConfigurationError('search.postgresUrl is required when search.indexBackend is "postgres" (or set BASHIRWEB_POSTGRES_URL)');
    if (!/^postgres(ql)?:\/\//i.test(value.search.postgresUrl)) throw new ConfigurationError('search.postgresUrl must start with postgres:// or postgresql://');
  }
  return value;
}

export const CONFIG_FILE_NAMES = ['bashirweb.config.ts', 'bashirweb.config.mts', 'bashirweb.config.js', 'bashirweb.config.mjs', 'bashirweb.config.json'];

/** Finds a config file in `cwd`, returning its absolute path or undefined. */
export function findConfigFile(cwd = process.cwd()): string | undefined {
  for (const name of CONFIG_FILE_NAMES) {
    const p = join(cwd, name);
    if (existsSync(p)) return p;
  }
  return undefined;
}

/**
 * Loads a configuration file (TypeScript, JavaScript or JSON).
 * TypeScript files rely on Node's built-in type stripping (Node >= 22.18, or 22.6+ with --experimental-strip-types).
 */
export async function loadConfigFile(path: string): Promise<BashirWebUserConfig> {
  const abs = resolve(path.startsWith('~') ? path.replace(/^~/, homedir()) : path);
  if (!existsSync(abs)) throw new ConfigurationError(`Configuration file not found: ${abs}`);
  if (abs.endsWith('.json')) {
    try {
      return JSON.parse(readFileSync(abs, 'utf8')) as BashirWebUserConfig;
    } catch (error) {
      throw new ConfigurationError(`Failed to parse ${abs}: ${(error as Error).message}`, { cause: error });
    }
  }
  try {
    const mod = (await import(pathToFileURL(abs).href)) as { default?: unknown };
    const config = mod.default ?? mod;
    if (!isPlainObject(config)) throw new ConfigurationError(`${abs} must export a configuration object as default export`);
    return config as BashirWebUserConfig;
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    const hint = /\.m?ts$/.test(abs)
      ? 'TypeScript config files require Node.js >= 22.18 (native type stripping). Use bashirweb.config.mjs or .json on older versions.'
      : undefined;
    throw new ConfigurationError(`Failed to load ${abs}: ${(error as Error).message}`, { cause: error, ...(hint ? { hint } : {}) });
  }
}
