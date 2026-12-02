import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { configFromEnv, findConfigFile, loadConfigFile, resolveConfig, type BashirWebConfig, type BashirWebUserConfig } from '@bashirweb/core';
import { BashirWebServer } from '@bashirweb/server';
import { LocalServerBackend } from './backend.js';
import { LocalRuntime } from './local.js';
import { createAgentTools } from './tools.js';

export interface StartServerOptions {
  config?: BashirWebUserConfig;
  configFile?: string | false;
  env?: boolean;
  /** Directory with the built dashboard (served at `/` when server.dashboard is true). */
  dashboardDir?: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

function staticHandler(dir: string) {
  const root = resolve(dir);
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname.startsWith('/v1/')) return false;
    let file = normalize(join(root, decodeURIComponent(url.pathname)));
    if (!file.startsWith(root)) return false;
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    } catch {
      file = join(root, 'index.html'); // SPA fallback
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file)] ?? 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
      });
      res.end(body);
      return true;
    } catch {
      return false;
    }
  };
}

/** Starts the hosted BashirWeb server with a local runtime backend. */
export async function startServer(options: StartServerOptions = {}): Promise<{ server: BashirWebServer; url: string; config: BashirWebConfig }> {
  const file = options.configFile === false ? undefined : (options.configFile ?? findConfigFile());
  const fileConfig = file ? await loadConfigFile(file) : undefined;
  const config = resolveConfig(fileConfig, options.env === false ? undefined : configFromEnv(), options.config, { runtime: { mode: 'local' } });
  const runtime = new LocalRuntime({ config, hosted: true });
  try {
    const backend = new LocalServerBackend(runtime, createAgentTools(runtime));
    const server = new BashirWebServer({
      config,
      backend,
      logger: runtime.logger.child('server'),
      ...(config.server.dashboard && options.dashboardDir ? { staticHandler: staticHandler(options.dashboardDir) } : {}),
    });
    const { url } = await server.listen();
    return { server, url, config };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
