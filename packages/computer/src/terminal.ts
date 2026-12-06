import { spawn } from 'node:child_process';
import { ValidationError, RuntimeError } from '@dream_engine/core';
import { ToolRegistry, defineTool, type ToolContext } from '@dream_engine/agent';
import type { GateLike } from './permission.js';

/** Host dependencies for the terminal tools. */
export interface TerminalHost {
  gate: GateLike;
  cwd: string;
  maxOutputBytes?: number;
  timeoutMs?: number;
}

const DEFAULT_MAX_OUTPUT = 64 * 1024;
const DEFAULT_TIMEOUT = 30_000;

/** Sensitive environment variable names that must never be passed to subprocesses. */
const SENSITIVE_ENV_PATTERNS = /^(.*_(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH|SESSION|COOKIE).*|.*\.(env|pem|key|crt|cert).*)$/i;

/** Returns a sanitized copy of the environment with sensitive variables removed. */
function getSafeEnv(): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value == null) continue;
    if (SENSITIVE_ENV_PATTERNS.test(key)) continue;
    safe[key] = value;
  }
  // Always pass a minimal set required for basic operation.
  if (!safe.PATH) safe.PATH = process.env.PATH ?? '/usr/bin:/bin';
  if (!safe.HOME) safe.HOME = process.env.HOME ?? '/tmp';
  if (!safe.LANG) safe.LANG = process.env.LANG ?? 'C.UTF-8';
  return safe;
}

/**
 * Splits a command string into argv without invoking a shell.
 * This prevents shell injection — the command is executed as a single process
 * with explicit arguments, never through `sh -c`.
 */
export function parseCommand(command: string): string[] {
  if (!command?.trim()) throw new ValidationError('Command must be a non-empty string');
  const tokens: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ' ' || ch === '\t' || ch === '\n') {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  if (!tokens.length) throw new ValidationError('Command is empty');
  return tokens;
}

/**
 * Creates the terminal tools for Agent 2. Every command is checked against the
 * {@link GateLike} permission gate before execution. Commands are run via `spawn`
 * (no shell), with bounded output and a timeout.
 */
export function createTerminalTools(host: TerminalHost): ToolRegistry {
  const maxOutput = host.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
  const timeout = host.timeoutMs ?? DEFAULT_TIMEOUT;

  const registry = new ToolRegistry();

  registry.register(
    defineTool({
      name: 'computer_run_command',
      description: 'Run a terminal command and return bounded stdout/stderr. Checked against the permission gate.',
      inputSchema: {
        type: 'object',
        properties: { command: { type: 'string', description: 'The command to run (argv string, no shell).' } },
        required: ['command'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
      handler: async (args: { command: string }, ctx: ToolContext) => {
        const check = host.gate.checkCommand(args.command);
        if (!check.allowed) throw new RuntimeError(check.reason ?? 'Command denied');

        const argv = parseCommand(args.command);
        return new Promise((resolve, reject) => {
          const proc = spawn(argv[0]!, argv.slice(1), {
            cwd: host.cwd,
            // Pass a restricted environment: no secrets, tokens, or sensitive vars.
            // The gate's checkCommand already validates the command; the env is sanitized
            // to prevent leaking credentials through command execution.
            env: { ...getSafeEnv() },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let stdout = '';
          let stderr = '';
          let outputBytes = 0;
          let timedOut = false;

          const timer = setTimeout(() => {
            timedOut = true;
            proc.kill('SIGKILL');
          }, timeout);

          proc.stdout?.on('data', (chunk: Buffer) => {
            outputBytes += chunk.length;
            if (outputBytes <= maxOutput) stdout += chunk.toString();
          });
          proc.stderr?.on('data', (chunk: Buffer) => {
            outputBytes += chunk.length;
            if (outputBytes <= maxOutput) stderr += chunk.toString();
          });

          proc.on('error', (error) => {
            clearTimeout(timer);
            reject(new RuntimeError(`Command failed to spawn: ${error.message}`));
          });

          proc.on('close', (code) => {
            clearTimeout(timer);
            resolve({
              data: {
                command: args.command,
                exitCode: code,
                stdout: stdout.slice(0, maxOutput),
                stderr: stderr.slice(0, maxOutput),
                timedOut,
                truncated: outputBytes > maxOutput,
              },
            });
          });

          const signal = ctx.signal;
          if (signal) {
            const abortHandler = () => {
              clearTimeout(timer);
              proc.kill('SIGKILL');
              reject(new RuntimeError('Command aborted'));
            };
            signal.addEventListener('abort', abortHandler, { once: true });
            // Remove the abort listener when the process exits normally to
            // prevent listener accumulation on long-lived AbortSignals.
            const closeHandler = () => {
              signal.removeEventListener('abort', abortHandler);
            };
            proc.on('close', closeHandler);
          }
        });
      },
    }),
  );

  registry.register(
    defineTool({
      name: 'computer_command_allowlist',
      description: 'List the commands that are safe to run at the current permission level.',
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      annotations: { readOnlyHint: true },
      handler: async () => {
        const caps = host.gate.capabilities;
        const allowlist = caps.executeAny ? 'all commands' : caps.execute ? 'safe commands (allowlist)' : 'none';
        return {
          data: {
            level: host.gate.level,
            execute: caps.execute,
            executeAny: caps.executeAny,
            allowlist,
          },
        };
      },
    }),
  );

  return registry;
}
