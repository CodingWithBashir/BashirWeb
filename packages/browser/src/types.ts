import type { BashirWebConfig, EventBus, Logger } from '@dream_engine/core';
import type { ApprovalManager, NetworkPolicy, SecurityPolicyEngine } from '@dream_engine/security';
import type { LocatorMemory, RecoveryEngine } from './smart/recovery.js';
import type { ApiCookieJar, ApiRequest } from './api-request.js';
import type { ArtifactManager } from './artifacts.js';

/** Structured result returned by every interaction. */
export interface ActionResult {
  success: boolean;
  action: string;
  target: string;
  url: string;
  duration: number;
  error: { code: string; message: string } | null;
  element?: { ref: string; role: string; name: string; selector: string };
  recovered?: boolean;
  details?: Record<string, unknown>;
}

/** Shared services injected into browsers, contexts and pages. */
export interface BrowserServices {
  config: BashirWebConfig;
  events: EventBus;
  logger: Logger;
  approvals: ApprovalManager;
  /** Security policy engine for consequential-action classification (hint, per-site rules, localisations). */
  policyEngine: SecurityPolicyEngine;
  recovery: RecoveryEngine;
  memory: LocatorMemory;
  /** Network policy used for navigation pre-checks. Null disables checks (not recommended). */
  policy: NetworkPolicy | null;
  downloadsDir: string;
  screenshotsDir: string;
  /** Artifact retention, quotas and output-path confinement (created by BashirWeb; optional for custom hosts). */
  artifacts?: ArtifactManager;
  /**
   * True inside the hosted server: code-execution APIs are always refused and output paths are
   * confined to the data directory, whatever the config says (defence in depth).
   */
  hosted?: boolean;
  /**
   * @internal Creates policy-checked API clients (set by BrowserManager, which owns the egress proxy).
   * Used by `context.request()` to share the context's cookie jar.
   */
  createApiRequest?: (options: { userAgent?: string; extraHTTPHeaders?: Record<string, string>; jar?: ApiCookieJar }) => Promise<ApiRequest>;
}
