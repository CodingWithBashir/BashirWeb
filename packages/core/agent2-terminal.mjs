#!/usr/bin/env node
/**
 * BashirWeb Agent 2 Terminal — Computer Agent Bridge (CLI wrapper)
 *
 * Thin CLI wrapper around the `startAgent2Terminal()` library API exported
 * from the `bashirweb` package. Agent 2 uses the same Chrome extension + AI
 * chat tab as Agent 1 for reasoning (no Ollama needed), but executes local
 * filesystem and terminal commands instead of browser actions.
 *
 * Usage:
 *   node packages/core/agent2-terminal.mjs
 *   node packages/core/agent2-terminal.mjs --port 8766
 *   node packages/core/agent2-terminal.mjs --permission observe
 *   node packages/core/agent2-terminal.mjs --permission execute
 *   node packages/core/agent2-terminal.mjs --permission full
 *   node packages/core/agent2-terminal.mjs --cwd /path/to/dir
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
  port: 8766,
  host: '127.0.0.1',
  permission: 'observe',
  cwd: process.cwd(),
  maxSteps: 25,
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
    case '--permission':
    case '--level':
      options.permission = args[++i];
      break;
    case '--cwd':
      options.cwd = args[++i];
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
      console.log(`BashirWeb Agent 2 Terminal — Computer Agent Bridge

Usage: node agent2-terminal.mjs [options]

Options:
  --port <n>             Local service port (default: 8766)
  --host <addr>          Local service host (default: 127.0.0.1)
  --permission <level>   Permission level (default: observe)
                         observe      — read-only, no writes, no execution
                         execute-safe — run safe commands (ls, cat, echo, etc.)
                         execute      — run any command within roots
                         full         — unrestricted access
  --cwd <dir>            Working directory (default: current directory)
  --max-steps <n>        Maximum reasoning steps per task (default: 25)
  --step-timeout <ms>    Per-step timeout (default: 60000)
  --response-timeout <ms> AI response timeout (default: 120000)
  -h, --help             Show this help

Agent 2 uses the same Chrome extension + AI chat tab as Agent 1 for
reasoning — no Ollama or local model needed. It executes local filesystem
and terminal commands instead of browser actions.

After starting, the service generates a short auth token. Paste it into
the Chrome extension popup and click Connect. Once connected, type your
task at the Bashirweb> prompt.

For programmatic use, import startAgent2Terminal from 'bashirweb' in your
own code instead of running this script.

The Chrome extension must be loaded from packages/chrome-extension/ and
connected to this service. The extension relays prompts/responses between
Agent 2 and the AI chat tab.`);
      process.exit(0);
      break;
    default:
      break;
  }
}

// ── Dynamically import the built library ───────────────────────────────────

async function main() {
  let startAgent2Terminal;
  try {
    const mod = await import(join(REPO_ROOT, 'packages/bashirweb/dist/agent2-terminal.js'));
    startAgent2Terminal = mod.startAgent2Terminal;
  } catch {
    try {
      const mod = await import(join(REPO_ROOT, 'packages/bashirweb/src/agent2-terminal.ts'));
      startAgent2Terminal = mod.startAgent2Terminal;
    } catch (error) {
      console.error('❌ Could not load the Agent 2 Terminal module.');
      console.error('   Build the package first: pnpm build');
      console.error(`   Error: ${error.message}`);
      process.exit(1);
    }
  }

  if (!startAgent2Terminal) {
    console.error('❌ startAgent2Terminal is not available.');
    process.exit(1);
  }

  await startAgent2Terminal(options);
}

main().catch((error) => {
  console.error(`\nFatal error: ${error.message}`);
  process.exit(1);
});
