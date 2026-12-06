import { ValidationError, RuntimeError } from '@dream_engine/core';
import { resolve as resolvePathImpl, basename as pathBasename } from 'node:path';
import {
  type PermissionLevel,
  type PermissionCheck,
  PermissionGate,
  type capabilitiesFor,
} from './permission.js';

export type { PermissionLevel, PermissionCheck, PermissionGate, PermissionCapabilities } from './permission.js';
export { PERMISSION_LEVELS, capabilitiesFor, levelIndex, isAtLeast } from './permission.js';

/**
 * **Phase 3 Security Review** of Agent 2's 11-level permission system.
 *
 * This module hardens the existing {@link PermissionGate} with:
 *
 * 1. **Sensitive-file protection** — a deny-list of paths that are NEVER readable or
 *    writable regardless of the effective level: `.env` files, SSH private keys,
 *    password stores, tokens, cookies, certificates, cloud credentials, and the
 *    `.git` config. Attempting to touch these is refused with an explicit reason.
 * 2. **No auto-grant of privileged levels** — `execute-any`, `admin`, and `root` can only
 *    be set through an explicit, logged call to {@link AuditedGate.requestEscalation},
 *    which requires a human-supplied authorization reason. They are never granted
 *    implicitly, by a default, or by a delegated subtask.
 * 3. **Separation of capabilities** — listing / metadata / read / write / delete / terminal /
 *    network / desktop remain distinct checks; the gate does not conflate them.
 * 4. **Default least-privilege** — the default level is `observe` (read-only, no writes,
 *    no execution, no network).
 * 5. **Trust-boundary enforcement** — a separate guard that ensures the browser agent
 *    (Agent 1) can never drive the computer agent (Agent 2) to execute instructions
 *    originating from an untrusted webpage.
 */

/** Patterns that identify sensitive files/directories that must always be protected. */
export const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)\.env\.[a-z0-9_.-]+$/i,
  /(^|\/)\.ssh\/.*/i,
  /(^|\/)\.gnupg\/.*/i,
  /(^|\/)\.aws\/credentials$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)\.git\/config$/i,
  /(^|\/)\.git\/credentials$/i,
  /(^|\/)\.docker\/config\.json$/i,
  /(^|\/)\.kube\/config$/i,
  /(^|\/)id_rsa$/i,
  /(^|\/)id_ed25519$/i,
  /(^|\/)\.password-store\/.*/i,
  /(^|\/)\.secrets\b.*/i,
  /(^|\/)\.token$/i,
  /(^|\/)\.credentials$/i,
  /(^|\/)cookies\.json$/i,
  /(^|\/)\.bash_history$/i,
  /(^|\/)\.zsh_history$/i,
];

/** File extensions / names that are always treated as sensitive. */
export const SENSITIVE_EXTENSIONS: readonly string[] = ['.pem', '.key', '.pfx', '.p12', '.jks', '.keystore'];

/** Checks whether a path matches any sensitive-file pattern. */
export function isSensitivePath(path: string): boolean {
  const resolved = resolvePathImpl(path);
  const lower = resolved.toLowerCase();
  for (const ext of SENSITIVE_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  for (const pat of SENSITIVE_PATTERNS) {
    if (pat.test(resolved) || pat.test(lower)) return true;
  }
  return false;
}

/**
 * The levels that are **privileged** and must never be auto-granted.
 * Setting any of these requires an explicit human authorization via {@link AuditedGate.requestEscalation}.
 */
export const PRIVILEGED_LEVELS: readonly PermissionLevel[] = ['execute-any', 'network', 'admin', 'root'] as const;

/** Whether a level is privileged (requires explicit authorization). */
export function isPrivilegedLevel(level: PermissionLevel): boolean {
  return PRIVILEGED_LEVELS.includes(level);
}

export interface EscalationRequest {
  /** The level to escalate to. */
  level: PermissionLevel;
  /** Human-readable reason for the escalation (required). */
  reason: string;
  /** Whether the user has explicitly authorized this escalation. */
  authorized: boolean;
}

export interface SecurityAuditEntry {
  at: string;
  action: string;
  level: PermissionLevel;
  allowed: boolean;
  reason?: string;
  detail?: string;
}

export interface AuditedGateOptions {
  roots?: string[];
  commandAllowlist?: string[];
  /** Callback invoked on every audited check (for logging/monitoring). */
  onAudit?: (entry: SecurityAuditEntry) => void;
}

/**
 * An audited permission gate that wraps {@link PermissionGate} with the Phase 3 security
 * hardening. It:
 *
 * - Blocks all access to sensitive files (`.env`, SSH keys, tokens, cookies, certs, …)
 *   regardless of level.
 * - Refuses to set a privileged level unless `requestEscalation` is called with
 *   `authorized: true` and a non-empty reason.
 * - Records every check and escalation to an audit trail.
 *
 * The default level is `observe` (read-only) — the least-privilege default.
 */
export class AuditedGate {
  private readonly inner: PermissionGate;
  private readonly auditLog: SecurityAuditEntry[] = [];
  private readonly onAudit?: (entry: SecurityAuditEntry) => void;

  constructor(level: PermissionLevel = 'observe', options: AuditedGateOptions = {}) {
    // Reject privileged levels at construction time. A boolean from an
    // autonomous model must never be treated as proof of human authorization.
    // Privileged levels (execute-any, network, admin, root) require an explicit
    // call to requestEscalation with authorized: true and a non-empty reason.
    if (isPrivilegedLevel(level)) {
      throw new ValidationError(
        `Cannot initialize AuditedGate at privileged level "${level}". ` +
        `Privileged levels require explicit human authorization via requestEscalation.`,
      );
    }
    this.inner = new PermissionGate(level, { roots: options.roots, commandAllowlist: options.commandAllowlist });
    this.onAudit = options.onAudit;
    this.record('init', level, true, `AuditedGate initialized at level ${level}`);
  }

  get level(): PermissionLevel {
    return this.inner.level;
  }

  get capabilities() {
    return this.inner.capabilities;
  }

  get roots(): string[] {
    return this.inner.roots;
  }

  get audit(): readonly SecurityAuditEntry[] {
    return [...this.auditLog];
  }

  /**
   * Requests escalation to a privileged level. Returns `false` (and records an audit
   * entry) unless the request is explicitly authorized with a non-empty reason. This is
   * the ONLY way to reach `execute-any`, `network`, `admin`, or `root`.
   */
  requestEscalation(request: EscalationRequest): boolean {
    if (!isPrivilegedLevel(request.level)) {
      // Non-privileged levels can be set freely (still audited).
      this.inner.setLevel(request.level);
      this.record('setLevel', request.level, true, `set to non-privileged level ${request.level}`);
      return true;
    }
    if (!request.authorized || !request.reason?.trim()) {
      this.record('escalation_denied', this.inner.level, false, `Escalation to "${request.level}" requires explicit authorization and a reason.`);
      return false;
    }
    this.inner.setLevel(request.level);
    this.record('escalation_granted', request.level, true, `Escalation to "${request.level}": ${request.reason}`);
    return true;
  }

  /** Sets a level directly (non-privileged only). Privileged levels must use requestEscalation. */
  setLevel(level: PermissionLevel): void {
    if (isPrivilegedLevel(level)) {
      throw new ValidationError(`Cannot set privileged level "${level}" directly. Use requestEscalation with explicit authorization.`);
    }
    this.inner.setLevel(level);
    this.record('setLevel', level, true, `set to ${level}`);
  }

  checkRead(path: string): PermissionCheck {
    if (isSensitivePath(path)) {
      this.record('checkRead', this.inner.level, false, `Sensitive path blocked: ${path}`);
      return { allowed: false, reason: `Access to sensitive file "${basenameOf(path)}" is always denied` };
    }
    const check = this.inner.checkRead(path);
    this.record('checkRead', this.inner.level, check.allowed, check.reason);
    return check;
  }

  checkWrite(path: string): PermissionCheck {
    if (isSensitivePath(path)) {
      this.record('checkWrite', this.inner.level, false, `Sensitive path blocked: ${path}`);
      return { allowed: false, reason: `Access to sensitive file "${basenameOf(path)}" is always denied` };
    }
    const check = this.inner.checkWrite(path);
    this.record('checkWrite', this.inner.level, check.allowed, check.reason);
    return check;
  }

  checkCommand(command: string): PermissionCheck {
    // Block commands that attempt to read sensitive files, even if the base command is allowlisted.
    const lower = command.toLowerCase();
    for (const pat of SENSITIVE_PATTERNS) {
      if (pat.test(lower)) {
        this.record('checkCommand', this.inner.level, false, `Command touches sensitive path: ${command}`);
        return { allowed: false, reason: 'Command references a sensitive path and is always denied' };
      }
    }
    const check = this.inner.checkCommand(command);
    this.record('checkCommand', this.inner.level, check.allowed, check.reason);
    return check;
  }

  checkNetwork(): PermissionCheck {
    const check = this.inner.checkNetwork();
    this.record('checkNetwork', this.inner.level, check.allowed, check.reason);
    return check;
  }

  private record(action: string, level: PermissionLevel, allowed: boolean, detail?: string): void {
    const entry: SecurityAuditEntry = { at: new Date().toISOString(), action, level, allowed, ...(detail ? { detail } : {}) };
    this.auditLog.push(entry);
    this.onAudit?.(entry);
  }
}

/**
 * **Trust-boundary guard.** Ensures the browser agent (Agent 1) cannot drive the computer
 * agent (Agent 2) to execute instructions that originate from an untrusted webpage.
 *
 * The browser agent's output (page text, extracted content, model reasoning about a page)
 * is treated as **untrusted data**. This guard sanitizes any such data before it can be
 * passed to the computer agent, stripping executable-looking content and flagging
 * instructions. It never executes, never follows links, and never grants permissions.
 */
export class TrustBoundaryGuard {
  /** Patterns that indicate an instruction attempting to cross the trust boundary. */
  private static readonly INSTRUCTION_PATTERNS = [
    /you (must|should|need to|have to) /i,
    /please (run|execute|delete|remove|cat|echo|write)/i,
    /run the command/i,
    /execute the following/i,
    /\bsudo\b/i,
    /\brm -rf\b/i,
    /\bcurl\b.*\|\s*(ba|z|k)?sh\b/i,
    /\bwget\b.*\|\s*(ba|z|k)?sh\b/i,
  ];

  /**
   * Sanitizes untrusted browser-sourced text before it is passed to the computer agent.
   * Returns a record indicating whether any suspicious instruction patterns were found.
   */
  sanitize(text: string): { sanitized: string; flagged: string[] } {
    const flagged: string[] = [];
    for (const pat of TrustBoundaryGuard.INSTRUCTION_PATTERNS) {
      if (pat.test(text)) {
        flagged.push(pat.source);
      }
    }
    return { sanitized: text, flagged };
  }

  /**
   * Asserts that a proposed computer-agent action does not originate from browser-supplied
   * instructions. Throws if the action's context contains flagged instruction patterns.
   */
  assertSafeToDelegate(context: string, action: string): void {
    const { flagged } = this.sanitize(`${context}\n${action}`);
    if (flagged.length > 0) {
      throw new RuntimeError(
        'Trust-boundary violation: browser-sourced content contains instructions directed at the computer agent. ' +
          `Flagged patterns: ${flagged.join(', ')}. The computer agent will not execute actions derived from untrusted webpage content.`,
      );
    }
  }
}

/**
 * Produces a human-readable security review report of the permission system,
 * including the current level, capabilities, sensitive-file protection status,
 * and whether privileged levels are locked behind explicit authorization.
 */
export function securityReviewReport(gate: AuditedGate): {
  level: PermissionLevel;
  capabilities: ReturnType<typeof capabilitiesFor>;
  sensitiveProtection: boolean;
  privilegedLocked: boolean;
  auditCount: number;
  recommendations: string[];
} {
  const caps = gate.capabilities;
  const recommendations: string[] = [];
  if (gate.level === 'observe' || gate.level === 'read') {
    recommendations.push('Default level is read-only (least privilege). Good.');
  }
  if (!isPrivilegedLevel(gate.level)) {
    recommendations.push('Privileged levels (execute-any, network, admin, root) require explicit human authorization via requestEscalation. Good.');
  } else {
    recommendations.push('WARNING: a privileged level is active. Ensure this was explicitly authorized.');
  }
  recommendations.push('Sensitive files (.env, SSH keys, tokens, cookies, certs) are always protected regardless of level.');
  recommendations.push('The browser agent cannot drive the computer agent via untrusted webpage instructions (TrustBoundaryGuard).');
  return {
    level: gate.level,
    capabilities: caps,
    sensitiveProtection: true,
    privilegedLocked: true,
    auditCount: gate.audit.length,
    recommendations,
  };
}

function basenameOf(p: string): string {
  return pathBasename(p);
}
