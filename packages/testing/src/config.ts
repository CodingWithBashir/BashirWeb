/**
 * Resolves the test configuration: loads `bashirweb.config.*` (or a programmatic
 * config), picks the `test` section and merges overrides.
 */
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import {
  ConfigurationError,
  configFromEnv,
  deepMerge,
  findConfigFile,
  loadConfigFile,
  resolveConfig,
  type BashirWebConfig,
  type BashirWebUserConfig,
} from '@dream_engine/core';
import type { TestConfig, TestRuntimeConfig } from './types.js';

/** Defaults for the test section (mirrors `defaultConfig()` in @dream_engine/core). */
export const TEST_DEFAULTS: TestConfig = {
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
  tags: [],
  env: {},
  trace: 'off',
  screenshot: 'only-on-failure',
  video: 'off',
  use: {},
};

export interface ResolveTestConfigOptions {
  /** Path to a config file, or false to skip discovery. */
  configFile?: string | false;
  /** Programmatic configuration (highest precedence). */
  config?: BashirWebUserConfig;
  /** Working directory used for config discovery and relative paths. */
  cwd?: string;
}

/** Resolves a full BashirWeb config plus its test section. */
export async function resolveTestConfig(options: ResolveTestConfigOptions = {}): Promise<TestRuntimeConfig> {
  const cwd = options.cwd ?? process.cwd();
  let configFile: string | undefined;
  if (options.configFile === false) {
    configFile = undefined;
  } else if (options.configFile) {
    configFile = resolve(options.configFile);
  } else {
    configFile = findConfigFile(cwd);
  }
  if (configFile && !existsSync(configFile)) throw new ConfigurationError(`Configuration file not found: ${configFile}`);
  const fileConfig = configFile ? await loadConfigFile(configFile) : undefined;
  const config: BashirWebConfig = resolveConfig(configFromEnv(), fileConfig, options.config);
  const baseDir = configFile ? dirname(configFile) : cwd;
  const test = deepMerge(TEST_DEFAULTS, (config as unknown as { test?: Partial<TestConfig> }).test ?? {}) as TestConfig;
  return { config, test, configFile, baseDir };
}

/** Resolves a path relative to the config base directory. */
export function resolveFromBase(baseDir: string, path: string): string {
  return isAbsolute(path) ? path : resolve(baseDir, path);
}

export type { BashirWebConfig, BashirWebUserConfig, TestRuntimeConfig };
