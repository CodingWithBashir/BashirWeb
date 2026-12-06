import { ValidationError } from '@dream_engine/core';
import { resolve as resolvePathImpl, sep as pathSep, basename as pathBasename } from 'node:path';

/**
 * Agent 2's **11-level permission gate**. Levels are cumulative: a higher level
 * grants every capability of the levels below it, plus more. The agent's effective
 * level is set once at construction (or via {@link PermissionGate.setLevel}) and every
 * filesystem / terminal / network action is checked against it before execution.
 *
 * The scale goes from fully locked down to fully unrestricted, so an operator can pick
 * the least privilege that still lets a task succeed.
 */
export const PERMISSION_LEVELS = [
  'deny', // 1 — nothing allowed
  'observe', // 2 — read-only, no writes, no execution
  'read', // 3 — read files within roots
  'workspace', // 4 — read + write within roots
  'tmp', // 5 — write to temp directories
  'execute-safe', // 6 — run read-only / safe commands
  'execute', // 7 — run arbitrary commands within roots
  'execute-any', // 8 — run arbitrary commands anywhere
  'network', // 9 — allow outbound network access
  'admin', // 10 — full system access (sudo-like)
  'root', // 11 — unrestricted (root)
] as const;

export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

export interface PermissionCapabilities {
  /** Read files (within roots unless level >= execute-any). */
  read: boolean;
  /** Write / create / delete files (within roots, or anywhere at higher levels). */
  write: boolean;
  /** Run terminal commands. */
  execute: boolean;
  /** Run arbitrary (non-allowlisted) commands. */
  executeAny: boolean;
  /** Access the network. */
  network: boolean;
  /** Escalate privileges (sudo). */
  admin: boolean;
}

const CAPABILITIES: Record<PermissionLevel, PermissionCapabilities> = {
  deny: { read: false, write: false, execute: false, executeAny: false, network: false, admin: false },
  observe: { read: true, write: false, execute: false, executeAny: false, network: false, admin: false },
  read: { read: true, write: false, execute: false, executeAny: false, network: false, admin: false },
  workspace: { read: true, write: true, execute: false, executeAny: false, network: false, admin: false },
  tmp: { read: true, write: true, execute: false, executeAny: false, network: false, admin: false },
  'execute-safe': { read: true, write: true, execute: true, executeAny: false, network: false, admin: false },
  execute: { read: true, write: true, execute: true, executeAny: false, network: false, admin: false },
  'execute-any': { read: true, write: true, execute: true, executeAny: true, network: false, admin: false },
  network: { read: true, write: true, execute: true, executeAny: true, network: true, admin: false },
  admin: { read: true, write: true, execute: true, executeAny: true, network: true, admin: true },
  root: { read: true, write: true, execute: true, executeAny: true, network: true, admin: true },
};

/** The level index (0-based) used for ordering / comparison. */
export function levelIndex(level: PermissionLevel): number {
  const i = PERMISSION_LEVELS.indexOf(level);
  if (i < 0) throw new ValidationError(`Unknown permission level: ${level}`);
  return i;
}

export function isAtLeast(level: PermissionLevel, required: PermissionLevel): boolean {
  return levelIndex(level) >= levelIndex(required);
}

export function capabilitiesFor(level: PermissionLevel): PermissionCapabilities {
  return { ...CAPABILITIES[level] };
}

export interface PermissionCheck {
  allowed: boolean;
  reason?: string;
}

/**
 * Minimal structural interface for any permission gate (PermissionGate or AuditedGate).
 * Used by filesystem/terminal hosts so they don't depend on the concrete gate class.
 */
export interface GateLike {
  readonly level: PermissionLevel;
  readonly capabilities: PermissionCapabilities;
  checkRead(path: string): PermissionCheck;
  checkWrite(path: string): PermissionCheck;
  checkCommand(command: string): PermissionCheck;
  checkNetwork(): PermissionCheck;
}

/**
 * The permission gate. Holds the effective level and checks actions against it.
 * Filesystem and terminal operations consult this gate before they do anything.
 */
export class PermissionGate {
  private _level: PermissionLevel;
  private readonly _roots: string[];
  private readonly commandAllowlist: string[];

  constructor(level: PermissionLevel = 'observe', options: { roots?: string[]; commandAllowlist?: string[] } = {}) {
    this._level = level;
    this._roots = options.roots ?? [];
    this.commandAllowlist = options.commandAllowlist ?? SAFE_COMMANDS;
  }

  get level(): PermissionLevel {
    return this._level;
  }

  get levelIndex(): number {
    return levelIndex(this._level);
  }

  get capabilities(): PermissionCapabilities {
    return capabilitiesFor(this._level);
  }

  get roots(): string[] {
    return [...this._roots];
  }

  setLevel(level: PermissionLevel): void {
    if (!PERMISSION_LEVELS.includes(level)) throw new ValidationError(`Unknown permission level: ${level}`);
    this._level = level;
  }

  /** Whether a path falls inside one of the configured roots. */
  isPathWithinRoots(path: string): boolean {
    if (!this._roots.length) return false;
    const resolved = resolvePath(path);
    return this._roots.some((root) => {
      const r = resolvePath(root);
      return resolved === r || resolved.startsWith(r.endsWith(sep()) ? r : r + sep());
    });
  }

  /** Checks a filesystem read. Reads must stay within roots unless the level grants unrestricted execution. */
  checkRead(path: string): PermissionCheck {
    if (!this.capabilities.read) return { allowed: false, reason: `Read is not permitted at level "${this._level}"` };
    // Reads must stay within roots unless the level grants unrestricted execution.
    if (this.capabilities.executeAny) return { allowed: true };
    if (this.isPathWithinRoots(path)) return { allowed: true };
    return { allowed: false, reason: `Read to "${path}" is outside the configured roots at level "${this._level}"` };
  }

  /** Checks a filesystem write (create/modify/delete). */
  checkWrite(path: string): PermissionCheck {
    if (!this.capabilities.write) return { allowed: false, reason: `Write is not permitted at level "${this._level}"` };
    // Writes must stay within roots unless the level grants unrestricted execution.
    if (this.capabilities.executeAny) return { allowed: true };
    if (this.isPathWithinRoots(path)) return { allowed: true };
    return { allowed: false, reason: `Write to "${path}" is outside the configured roots at level "${this._level}"` };
  }

  /** Checks a terminal command. Also validates paths in arguments against
   *  sensitive-file and root-boundary restrictions, so a command on the
   *  allowlist cannot be used to access sensitive files outside the roots. */
  checkCommand(command: string): PermissionCheck {
    if (!this.capabilities.execute) return { allowed: false, reason: `Execution is not permitted at level "${this._level}"` };
    if (this.capabilities.executeAny) return { allowed: true };
    // Within roots but not execute-any: only allowlisted (safe) commands.
    const base = basenameOf(command.trim().split(/\s+/)[0] ?? '');
    if (!this.commandAllowlist.includes(base)) {
      return { allowed: false, reason: `Command "${base}" is not in the allowlist at level "${this._level}"` };
    }
    // Even for allowlisted commands, validate that argument paths don't
    // escape the workspace roots or touch sensitive files. Commands like
    // `cat /etc/passwd` or `find / -name secrets` must be blocked.
    const argPaths = extractArgumentPaths(command, base);
    for (const argPath of argPaths) {
      const resolved = resolvePathImpl(argPath);
      if (isSensitivePathArg(resolved)) {
        return { allowed: false, reason: `Command "${base}" references a sensitive path: ${argPath}` };
      }
      // For read commands (cat, head, tail, grep, find), paths must be within roots.
      if (isReadCommand(base) && !this.isPathWithinRoots(resolved)) {
        return { allowed: false, reason: `Command "${base}" accesses path outside roots: ${argPath}` };
      }
    }
    return { allowed: true };
  }

  /** Checks network access. */
  checkNetwork(): PermissionCheck {
    if (!this.capabilities.network) return { allowed: false, reason: `Network access is not permitted at level "${this._level}"` };
    return { allowed: true };
  }
}

/** Commands considered read-only / safe to run at the execute-safe level. */
export const SAFE_COMMANDS = [
  'ls', 'cat', 'pwd', 'echo', 'head', 'tail', 'wc', 'grep', 'find', 'which', 'whoami',
  'date', 'uname', 'stat', 'file', 'diff', 'sort', 'uniq', 'cut', 'tr', 'awk', 'sed',
  'tree', 'du', 'df', 'free', 'env', 'printenv', 'id', 'hostname', 'uptime',
];

function resolvePath(p: string): string {
  return resolvePathImpl(p);
}

function sep(): string {
  return pathSep;
}

function basenameOf(p: string): string {
  return pathBasename(p);
}

/** Commands that read file paths from their arguments. */
const READ_COMMANDS = new Set(['cat', 'head', 'tail', 'grep', 'find', 'stat', 'file', 'diff', 'sort', 'uniq', 'cut', 'tr', 'awk', 'sed', 'tree', 'du']);

function isReadCommand(base: string): boolean {
  return READ_COMMANDS.has(base);
}

/** Sensitive path patterns for command-argument validation. */
const SENSITIVE_ARG_PATTERNS = [
  /\.env(\.|$)/i, /\.env\.[a-z0-9_.-]+$/i, /\.ssh\//i, /\.gnupg\//i,
  /\.aws\/credentials$/i, /\.npmrc$/i, /\.netrc$/i, /\.git\/config$/i,
  /\.git\/credentials$/i, /\.docker\/config\.json$/i, /\.kube\/config$/i,
  /id_rsa$/i, /id_ed25519$/i, /\.password-store\//i, /\.secrets\b/i,
  /\.token$/i, /\.credentials$/i, /cookies\.json$/i, /\.bash_history$/i, /\.zsh_history$/i,
  /\.pem$/i, /\.key$/i, /\.pfx$/i, /\.p12$/i, /\.jks$/i, /\.keystore$/i,
];

function isSensitivePathArg(resolved: string): boolean {
  const lower = resolved.toLowerCase();
  return SENSITIVE_ARG_PATTERNS.some((p) => p.test(lower));
}

/** Extracts file-path-like arguments from a command string. */
function extractArgumentPaths(command: string, _base: string): string[] {
  const tokens = command.trim().split(/\s+/).slice(1);
  const paths: string[] = [];
  for (const token of tokens) {
    // Skip options/flags
    if (token.startsWith('-')) continue;
    // Skip shell operators and pipes
    if (['|', '>', '<', '2>', '&&', ';'].includes(token)) continue;
    // Only consider tokens that look like paths
    if (token.startsWith('/') || token.startsWith('.') || token.includes('/')) {
      paths.push(token);
    }
  }
  return paths;
}
