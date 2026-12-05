/**
 * Built-in fixtures: `browser` (worker-scoped), `context`, `page` and `apiRequest`
 * (test-scoped), backed by the real BashirWeb browser stack.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus, Logger, type BashirWebConfig } from '@dream_engine/core';
import { ApprovalManager, SecurityPolicyEngine, networkPolicyFromConfig, type ConsequentialCategory } from '@dream_engine/security';
import { ensureDataDir } from '@dream_engine/storage';
import {
  ArtifactManager,
  BrowserManager,
  LocatorMemory,
  RecoveryEngine,
  type ApiRequest,
  type BashirBrowser,
  type BashirContext,
  type BashirPage,
  type BrowserServices,
  type ContextOptions,
  type LaunchConfig,
  type StorageState,
} from '@dream_engine/browser';
import type { FixtureMap } from './types.js';

/** Options for the built-in fixtures (merged over the resolved BashirWeb config). */
export interface BrowserFixtureOptions {
  engine?: 'chromium' | 'firefox' | 'webkit';
  headless?: boolean;
  executablePath?: string;
  channel?: string;
  args?: string[];
  slowMo?: number;
  /** Emulated device name (from `browsers.devices()`), e.g. "iPhone 15". */
  device?: string;
  /** Storage state (object or path) restored into every context. */
  storageState?: StorageState;
  /** Extra context options (viewport, locale, timezone, ...). */
  context?: Partial<ContextOptions>;
}

interface FixtureHost {
  services: BrowserServices;
  manager: BrowserManager;
  tempDirs: string[];
  options: BrowserFixtureOptions;
}

let host: FixtureHost | null = null;

/** Creates the shared browser host (idempotent per process). */
function getHost(config: BashirWebConfig, options: BrowserFixtureOptions): FixtureHost {
  if (host) return host;
  const dataDir = mkdtempSync(join(tmpdir(), 'bw-test-'));
  const paths = ensureDataDir(dataDir);
  const events = new EventBus();
  const logger = new Logger('bashirweb-test', { level: 'silent' });
  const services: BrowserServices = {
    config,
    events,
    logger,
    approvals: new ApprovalManager(config.security.approval.mode),
    policyEngine: new SecurityPolicyEngine({
      sites: config.security.approval.sites.map((site) => ({
        match: site.match,
        categories: site.categories as ConsequentialCategory[] | undefined,
        patterns: site.patterns?.map((p) => ({
          category: p.category as ConsequentialCategory,
          patterns: p.patterns.map((pat) => new RegExp(pat, 'i')),
        })),
        note: site.note,
      })),
    }),
    recovery: new RecoveryEngine({
      minConfidence: config.recovery.minConfidence,
      consequentialMinConfidence: config.recovery.consequentialMinConfidence,
    }),
    memory: new LocatorMemory(),
    policy: networkPolicyFromConfig(config),
    downloadsDir: paths.downloads,
    screenshotsDir: paths.screenshots,
    artifacts: new ArtifactManager(config, events, Date.now, false),
    hosted: false,
  };
  const manager = new BrowserManager(services);
  host = { services, manager, tempDirs: [dataDir], options };
  return host;
}

/** Releases the shared browser host (called when the worker exits). */
export async function disposeBrowserHost(): Promise<void> {
  if (!host) return;
  await host.manager.closeAll().catch(() => undefined);
  for (const dir of host.tempDirs) rmSync(dir, { recursive: true, force: true });
  host = null;
}

function launchConfig(options: BrowserFixtureOptions): LaunchConfig {
  const cfg: LaunchConfig = {};
  if (options.engine) cfg.engine = options.engine;
  if (options.headless !== undefined) cfg.headless = options.headless;
  if (options.executablePath) cfg.executablePath = options.executablePath;
  if (options.channel) cfg.channel = options.channel;
  if (options.args) cfg.args = options.args;
  if (options.slowMo !== undefined) cfg.slowMo = options.slowMo;
  return cfg;
}

/**
 * The built-in fixture set. The `browser` fixture is worker-scoped (one browser per
 * worker); `context`, `page` and `apiRequest` are test-scoped.
 */
export function createBrowserFixtures(config: BashirWebConfig, options: BrowserFixtureOptions = {}): FixtureMap {
  return {
    browser: [
      'worker',
      async (_deps: Record<string, unknown>, use: (value: BashirBrowser) => Promise<void>) => {
        const h = getHost(config, options);
        const browser: BashirBrowser = await h.manager.launch(launchConfig(options));
        try {
          await use(browser);
        } finally {
          await browser.close().catch(() => undefined);
        }
      },
    ],
    context: async (deps: Record<string, unknown>, use: (value: BashirContext) => Promise<void>) => {
      const browser = (await deps.browser) as BashirBrowser;
      const h = getHost(config, options);
      const device = options.device ? h.manager.devices().find((d) => d.name === options.device) : undefined;
      const context: BashirContext = await browser.newContext({
        ...(options.storageState !== undefined ? { storageState: options.storageState } : {}),
        ...(device ? { device } : {}),
        ...(options.context ?? {}),
      });
      try {
        await use(context);
      } finally {
        await context.close().catch(() => undefined);
      }
    },
    page: async (deps: Record<string, unknown>, use: (value: BashirPage) => Promise<void>) => {
      const context = (await deps.context) as BashirContext;
      const page: BashirPage = await context.newPage();
      try {
        await use(page);
      } finally {
        await page.close().catch(() => undefined);
      }
    },
    apiRequest: async (deps: Record<string, unknown>, use: (value: ApiRequest) => Promise<void>) => {
      const context = (await deps.context) as BashirContext;
      const request = await context.request();
      try {
        await use(request);
      } finally {
        await request.dispose().catch(() => undefined);
      }
    },
  };
}
