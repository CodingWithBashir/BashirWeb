#!/usr/bin/env node
/**
 * BashirWeb Agent 1 Terminal — Chrome Extension Bridge (CLI wrapper)
 *
 * Thin CLI wrapper around the `startAgent1Terminal()` library API exported
 * from the `bashirweb` package. Users who prefer a quick start can run this
 * script directly. For programmatic use, import `startAgent1Terminal` from
 * `bashirweb` in your own code.
 *
 * Usage:
 *   node packages/core/agent1-terminal.mjs
 *   node packages/core/agent1-terminal.mjs --port 8765
 *   node packages/core/agent1-terminal.mjs --full-access
 *   node packages/core/agent1-terminal.mjs --no-sandbox
 *
 * The service runs on localhost only. The Chrome extension polls it for
 * requests and sends back responses via HTTP.
 */

import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');

// ── Parse CLI arguments ───────────────────────────────────────────────────

const args = process.argv.slice(2);

const options = {
  port: 8765,
  host: '127.0.0.1',
  fullAccess: false,
  noSandbox: true,
  maxSteps: 30,
  stepTimeoutMs: 60_000,
  responseTimeoutMs: 120_000,
};

for (let i = 0; i < args.length; i++) {
  switch (args[i]) {
    case '--port':
      options.port = parseInt(args[++i], 10);
      break;
    case '--host':
      options.host = args[++i];
      break;
    case '--full-access':
      options.fullAccess = true;
      break;
    case '--no-sandbox':
      options.noSandbox = true;
      break;
    case '--sandbox':
      options.noSandbox = false;
      break;
    case '--max-steps':
      options.maxSteps = parseInt(args[++i], 10);
      break;
    case '--step-timeout':
      options.stepTimeoutMs = parseInt(args[++i], 10);
      break;
    case '--response-timeout':
      options.responseTimeoutMs = parseInt(args[++i], 10);
      break;
    case '--help':
    case '-h':
      console.log(`BashirWeb Agent 1 Terminal — Chrome Extension Bridge

Usage: node agent1-terminal.mjs [options]

Options:
  --port <n>             Local service port (default: 8765)
  --host <addr>          Local service host (default: 127.0.0.1)
  --full-access          Disable security restrictions — allow all URLs, shell
                         commands, and cookie access without approval.
  --no-sandbox           Launch Chrome with --no-sandbox (default: true)
  --sandbox              Launch Chrome with sandbox (overrides --no-sandbox)
  --max-steps <n>        Maximum reasoning steps per task (default: 30)
  --step-timeout <ms>    Per-step timeout (default: 60000)
  --response-timeout <ms> AI response timeout (default: 120000)
  -h, --help             Show this help

After starting, the service generates a short auth token and copies it to
your clipboard. Paste it into the Chrome extension popup and click Connect.
Once connected, type your task at the Bashirweb> prompt.

For programmatic use, import startAgent1Terminal from 'bashirweb' in your
own code instead of running this script.

The Chrome extension must be loaded from packages/chrome-extension/ and
connected to this service. The extension detects AI chat tabs and relays
prompts/responses between Agent 1 and the chat website.`);
      process.exit(0);
      break;
    default:
      // Ignore unknown args (users may pass task descriptions that are no
      // longer needed — the interactive prompt handles tasks).
      break;
  }
}

// ── Dynamically import the built library ───────────────────────────────────

// Node.js 22.6+ can strip TypeScript types natively with --experimental-strip-types.
// We try multiple import strategies so the script works regardless of whether
// the project has been built or not.

async function tryImport(paths) {
  for (const p of paths) {
    try {
      return await import(p);
    } catch {
      // Try next path
    }
  }
  throw new Error('All import paths failed');
}

async function main() {
  let startAgent1Terminal;

  // Strategy 1: Try the built dist output (if pnpm build has been run)
  try {
    const mod = await tryImport([
      join(REPO_ROOT, 'packages/bashirweb/dist/agent1-terminal.js'),
      join(REPO_ROOT, 'packages/bashirweb/dist/index.js'),
    ]);
    startAgent1Terminal = mod.startAgent1Terminal;
  } catch {
    // Strategy 2: Try importing the TypeScript source directly.
    // Node 22.6+ supports --experimental-strip-types for this.
    // If the user's Node version doesn't support it, they'll get a clear error.
    try {
      console.log('   No dist build found — importing TypeScript source directly.');
      console.log('   (If this fails, run: corepack pnpm install && corepack pnpm run build:packages)');
      const mod = await tryImport([
        join(REPO_ROOT, 'packages/bashirweb/src/agent1-terminal.ts'),
      ]);
      startAgent1Terminal = mod.startAgent1Terminal;
    } catch (error) {
      console.error('\n❌ Could not load the Agent 1 Terminal module.');
      console.error('   Build the package first:');
      console.error('     corepack pnpm install');
      console.error('     corepack pnpm run build:packages');
      console.error(`   Error: ${error.message}`);
      console.error('\n   Alternatively, run with Node 22.6+ which supports TypeScript natively:');
      console.error('     node --experimental-strip-types packages/core/agent1-terminal.mjs');
      process.exit(1);
    }
  }

  if (!startAgent1Terminal) {
    console.error('❌ startAgent1Terminal is not available.');
    process.exit(1);
  }

  await startAgent1Terminal(options);
}

main().catch((error) => {
  console.error(`\nFatal error: ${error.message}`);
  process.exit(1);
});
