import { BrowserLaunchError, InflightDeduper, ValidationError } from '@dream_engine/core';
import { EgressProxy } from '@dream_engine/security';
import { lstatSync, readlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { PlaywrightEngineAdapter } from './adapter/playwright.js';
import type { BrowserEngineAdapter, ContextOptions, DeviceDescriptor, EngineName, LaunchOptions, StorageState } from './adapter/types.js';
import { ApiRequest, type ApiCookieJar } from './api-request.js';
import { BashirBrowser } from './browser.js';
import type { BashirContext } from './context.js';
import type { BrowserServices } from './types.js';

export interface LaunchConfig {
  engine?: EngineName;
  headless?: boolean;
  executablePath?: string;
  channel?: string;
  args?: string[];
  slowMo?: number;
  /** Route traffic through the policy-enforcing egress proxy (default: true when a network policy is configured). */
  enforceNetworkPolicy?: boolean;
}

function launchError(error: unknown, options: LaunchOptions): BrowserLaunchError {
  const engine = options.engine;
  const message = (error as Error).message ?? String(error);
  const missing = /Executable doesn't exist|executable.*not found|ENOENT|Failed to launch/i.test(message);
  const locked = /already in use|existing browser session|profile.*(lock|in use)|SingletonLock/i.test(message);
  return new BrowserLaunchError(`Failed to launch ${engine}: ${message.split('\n')[0]}`, {
    cause: error,
    details: { engine, headless: options.headless },
    hint: missing
      ? `Install the browser with "npx playwright-core install ${engine}" (add --with-deps on Linux), or set browser.executablePath / BASHIRWEB_CHROMIUM_PATH to an existing Chromium.`
      : locked
        ? 'The profile directory is locked: another browser instance is using it, or a stale lock was left by a crashed/killed run. Stop any running BashirWeb/Chromium using this profile, or point BashirWeb at a different profile directory.'
        : 'Run "bashirweb doctor" for diagnostics.',
  });
}

/** The singleton lock files Chromium writes into a profile directory to mark it "in use". */
const SINGLETON_LOCK_FILES = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'] as const;

/**
 * Returns true if a PID is a live process. `process.kill(pid, 0)` sends no signal but
 * throws ESRCH when the process is gone and EPERM when it exists but is not ours.
 */
function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

/**
 * Chromium marks a profile directory as "in use" with singleton lock files
 * (`SingletonLock`, `SingletonCookie`, `SingletonSocket`). `SingletonLock` is a symlink whose
 * target is `<hostname>-<pid>`. When a previous run crashed or was killed, the lock is left
 * behind pointing at a dead PID, and the next `launchPersistentContext` refuses to start with
 * "profile is already in use". This removes locks whose owning PID is not alive so a crashed run
 * does not poison the profile. Locks held by a live process are left untouched.
 *
 * Returns the paths of the lock files removed.
 */
export function cleanupStaleProfileLocks(userDataDir: string): string[] {
  const removed: string[] = [];
  const lockPath = join(userDataDir, 'SingletonLock');
  let stale = true;
  // lstatSync does not follow symlinks, so it detects the SingletonLock symlink even when its
  // target name ("<host>-<pid>") is not a real file — which is always the case.
  try {
    lstatSync(lockPath);
    const target = readlinkSync(lockPath);
    const match = target.match(/(\d+)\s*$/);
    const pidStr = match?.[1];
    if (pidStr) {
      const pid = Number.parseInt(pidStr, 10);
      if (Number.isFinite(pid) && pid > 0 && pidIsAlive(pid)) stale = false;
    }
  } catch {
    // No SingletonLock, or it is not a readable symlink: treat as stale.
    stale = true;
  }
  if (!stale) return removed;
  for (const name of SINGLETON_LOCK_FILES) {
    const p = join(userDataDir, name);
    try {
      lstatSync(p);
      unlinkSync(p);
      removed.push(p);
    } catch {
      // Does not exist (or cannot be stat'd): nothing to remove.
    }
  }
  return removed;
}

/**
 * Launches, connects, reuses and cleans up browser processes.
 * A single shared browser is reused for sessions and one-off operations to avoid launching a process per action.
 */
export class BrowserManager {
  private readonly browsers = new Set<BashirBrowser>();
  private sharedBrowser: BashirBrowser | null = null;
  private readonly launching = new InflightDeduper<BashirBrowser>();
  /** Policy-enforcing egress proxies, keyed by whether they require per-launch credentials. */
  private readonly proxies = new Map<boolean, EgressProxy>();
  private readonly startingProxies = new Map<boolean, Promise<EgressProxy>>();

  constructor(
    readonly services: BrowserServices,
    readonly engineAdapter: BrowserEngineAdapter = new PlaywrightEngineAdapter(),
  ) {
    services.createApiRequest ??= ({ jar, ...options }) => this.newApiRequest(options, jar);
  }

  /**
   * Proxy credentials are defence in depth (the proxy binds to loopback and checks every connection
   * against the policy either way). WebKit does not answer the proxy's 407 challenge for downloads
   * started by `<a download>`, so those never leave the browser; WebKit gets an unauthenticated proxy.
   */
  private async ensureProxy(engine: EngineName): Promise<EgressProxy | null> {
    if (!this.services.policy) return null;
    const requireAuth = engine !== 'webkit';
    let starting = this.startingProxies.get(requireAuth);
    if (!starting) {
      const proxy = new EgressProxy({ policy: this.services.policy, requireAuth, logger: this.services.logger.child('egress') });
      starting = proxy.start().then(
        () => {
          this.proxies.set(requireAuth, proxy);
          return proxy;
        },
        (error: unknown) => {
          this.startingProxies.delete(requireAuth);
          throw error;
        },
      );
      this.startingProxies.set(requireAuth, starting);
    }
    return starting;
  }

  /** Connections blocked by the egress proxy (most recent last). */
  blockedConnections(): EgressProxy['blocked'] {
    return [...this.proxies.values()].flatMap((p) => p.blocked).sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  }

  /** Launches a new dedicated browser process. */
  async launch(config: LaunchConfig = {}): Promise<BashirBrowser> {
    const options = await this.buildLaunchOptions(config);
    let adapter;
    try {
      adapter = await this.engineAdapter.launch(options);
    } catch (error) {
      throw launchError(error, options);
    }
    const browser = new BashirBrowser(adapter, this.services, (b) => this.forget(b), Boolean(options.proxy));
    this.browsers.add(browser);
    this.services.events.emit('browser:launched', { browserId: browser.id, engine: options.engine, version: adapter.version() });
    return browser;
  }

  /**
   * Launches a browser with a persistent profile directory (cookies, storage, extensions and cache
   * survive restarts). The browser has exactly one context. Profiles hold credentials: keep the
   * directory private. Use `storageState` for portable, scoped authentication instead when possible.
   */
  async launchPersistent(
    userDataDir: string,
    config: LaunchConfig & { context?: Omit<ContextOptions, 'storageState'> } = {},
  ): Promise<{ browser: BashirBrowser; context: BashirContext }> {
    if (typeof userDataDir !== 'string' || !userDataDir.trim()) throw new ValidationError('userDataDir must be a non-empty path');
    const options = await this.buildLaunchOptions(config);
    const cfg = this.services.config.browser;
    const context: ContextOptions = {
      viewport: cfg.viewport,
      deviceScaleFactor: cfg.deviceScaleFactor,
      acceptDownloads: this.services.config.security.downloads.enabled,
      ...(config.context ?? {}),
    };
    if (cfg.userAgent && !context.userAgent) context.userAgent = cfg.userAgent;
    if (cfg.locale && !context.locale) context.locale = cfg.locale;
    const { mkdirSync } = await import('node:fs');
    mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    // A crashed or killed previous run can leave a stale singleton lock that makes Chromium
    // refuse to open the profile ("profile is already in use"). Clear dead locks first.
    cleanupStaleProfileLocks(userDataDir);
    let launched;
    try {
      launched = await this.engineAdapter.launchPersistent({ ...options, userDataDir, context });
    } catch (error) {
      // Still locked? Clear locks again and retry once. A live concurrent instance will still
      // fail, and launchError reports the profile-lock case with a clear hint.
      cleanupStaleProfileLocks(userDataDir);
      try {
        launched = await this.engineAdapter.launchPersistent({ ...options, userDataDir, context });
      } catch (retryError) {
        throw launchError(retryError, options);
      }
    }
    const browser = new BashirBrowser(launched.browser, this.services, (b) => this.forget(b), Boolean(options.proxy));
    this.browsers.add(browser);
    this.services.events.emit('browser:launched', { browserId: browser.id, engine: options.engine, version: launched.browser.version() });
    return { browser, context: browser.adoptContext(launched.context) };
  }

  /** Device descriptors for emulation (e.g. "iPhone 15", "Pixel 7"); pass `device` to `newContext`. */
  devices(): DeviceDescriptor[] {
    return this.engineAdapter.devices();
  }

  /** Looks up a device descriptor by exact name (case-insensitive). */
  device(name: string): DeviceDescriptor {
    const all = this.engineAdapter.devices();
    const d = all.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
    if (!d) {
      const near = all.filter((x) => x.name.toLowerCase().includes(String(name).toLowerCase().split(' ')[0] ?? '')).slice(0, 5);
      throw new ValidationError(`Unknown device "${name}"`, {
        hint: near.length ? `Did you mean: ${near.map((x) => x.name).join(', ')}?` : 'See browsers.devices() for the list.',
      });
    }
    return d;
  }

  /**
   * A standalone HTTP client for API calls. Each request and redirect hop is checked against the
   * network policy and sent through the egress proxy. Dispose it when done.
   */
  async newApiRequest(
    options: { storageState?: StorageState; userAgent?: string; extraHTTPHeaders?: Record<string, string> } = {},
    /** @internal */
    jar?: ApiCookieJar,
  ): Promise<ApiRequest> {
    const proxy = await this.ensureProxy('chromium');
    const o: Parameters<BrowserEngineAdapter['newApiRequest']>[0] = { ...options };
    if (proxy) o.proxy = proxy.playwrightProxy;
    if (!o.userAgent && this.services.config.browser.userAgent) o.userAgent = this.services.config.browser.userAgent;
    const adapter = await this.engineAdapter.newApiRequest(o);
    return new ApiRequest(
      adapter,
      this.services.policy,
      {
        timeout: this.services.config.browser.navigationTimeout,
        maxRedirects: this.services.config.network.maxRedirects,
      },
      jar ?? null,
    );
  }

  private async buildLaunchOptions(config: LaunchConfig): Promise<LaunchOptions> {
    const cfg = this.services.config.browser;
    const engine = config.engine ?? cfg.engine;
    if (!this.engineAdapter.supportedEngines.includes(engine))
      throw new ValidationError(`Engine ${engine} is not supported by adapter ${this.engineAdapter.name}`);
    const options: LaunchOptions = {
      engine,
      headless: config.headless ?? cfg.headless,
      args: [...cfg.args, ...(config.args ?? [])],
      slowMo: config.slowMo ?? cfg.slowMo,
      timeout: cfg.timeout,
      downloadsPath: this.services.downloadsDir,
    };
    const executablePath = config.executablePath ?? (engine === 'chromium' ? cfg.executablePath : undefined);
    if (executablePath) options.executablePath = executablePath;
    const channel = config.channel ?? cfg.channel;
    if (channel) options.channel = channel;
    if (config.enforceNetworkPolicy ?? true) {
      const proxy = await this.ensureProxy(engine);
      if (proxy) options.proxy = proxy.playwrightProxy;
    }
    return options;
  }

  /** Connects to an already running browser (Playwright server or Chromium CDP endpoint). */
  async connect(endpoint: string, options: { engine?: EngineName; headers?: Record<string, string> } = {}): Promise<BashirBrowser> {
    const engine = options.engine ?? this.services.config.browser.engine;
    let adapter;
    try {
      adapter = await this.engineAdapter.connect(endpoint, {
        engine,
        timeout: this.services.config.browser.timeout,
        ...(options.headers ? { headers: options.headers } : {}),
      });
    } catch (error) {
      throw new BrowserLaunchError(`Failed to connect to ${engine} at ${endpoint}: ${(error as Error).message.split('\n')[0]}`, { cause: error });
    }
    const browser = new BashirBrowser(adapter, this.services, (b) => this.forget(b));
    this.browsers.add(browser);
    this.services.events.emit('browser:launched', { browserId: browser.id, engine, version: adapter.version() });
    return browser;
  }

  /**
   * Returns the shared browser, launching it on first use and relaunching it if it crashed.
   * Concurrent callers share a single launch.
   */
  async shared(): Promise<BashirBrowser> {
    if (this.sharedBrowser?.isConnected()) return this.sharedBrowser;
    return this.launching.run('shared', async () => {
      if (this.sharedBrowser?.isConnected()) return this.sharedBrowser;
      this.sharedBrowser = await this.launch();
      return this.sharedBrowser;
    });
  }

  private forget(browser: BashirBrowser): void {
    this.browsers.delete(browser);
    if (this.sharedBrowser === browser) this.sharedBrowser = null;
  }

  list(): BashirBrowser[] {
    return [...this.browsers].filter((b) => b.isConnected());
  }

  /** Runtime health of every managed browser. */
  health(): { browsers: ReturnType<BashirBrowser['info']>[]; shared: string | null; proxy: { running: boolean; blocked: number } } {
    return {
      browsers: this.list().map((b) => b.info()),
      shared: this.sharedBrowser?.isConnected() ? this.sharedBrowser.id : null,
      proxy: { running: this.proxies.size > 0, blocked: [...this.proxies.values()].reduce((n, p) => n + p.blocked.length, 0) },
    };
  }

  /** Detects installed browser executables for each engine. */
  detectEngines(): Array<{ engine: EngineName; executablePath: string | null; source: 'config' | 'playwright' | 'missing' }> {
    return this.engineAdapter.supportedEngines.map((engine) => {
      if (engine === 'chromium' && this.services.config.browser.executablePath)
        return { engine, executablePath: this.services.config.browser.executablePath, source: 'config' as const };
      const p = this.engineAdapter.executablePath(engine);
      return { engine, executablePath: p, source: p ? ('playwright' as const) : ('missing' as const) };
    });
  }

  /** Closes all browsers and stops the egress proxy. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.browsers].map((b) => b.close().catch(() => undefined)));
    this.browsers.clear();
    this.sharedBrowser = null;
    if (this.proxies.size) {
      await Promise.all([...this.proxies.values()].map((p) => p.stop()));
      this.proxies.clear();
      this.startingProxies.clear();
    }
  }
}
