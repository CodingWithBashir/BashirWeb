import { ApprovalRequiredError, normalizeText, createId } from '@dream_engine/core';

export type ConsequentialCategory =
  'purchase' | 'financial' | 'account-deletion' | 'destructive' | 'messaging' | 'publishing' | 'form-submission' | 'authentication-change';

export interface ActionClassification {
  consequential: boolean;
  categories: ConsequentialCategory[];
  reasons: string[];
}

const RULES: Array<{ category: ConsequentialCategory; patterns: RegExp[] }> = [
  {
    category: 'purchase',
    patterns: [
      /\b(buy|purchase|checkout|check out|place (your )?order|order now|add to cart and pay|subscribe now|complete (purchase|order)|pay now|book now|confirm (order|booking|purchase))\b/,
    ],
  },
  { category: 'financial', patterns: [/\b(transfer|send money|withdraw|pay|payment|wire|donate|confirm payment|authorize payment)\b/] },
  { category: 'account-deletion', patterns: [/\b(delete|close|deactivate|terminate|remove) (my |your |the )?account\b/] },
  { category: 'destructive', patterns: [/\b(delete|remove|erase|destroy|wipe|drop|discard|revoke|cancel subscription|unsubscribe)\b/] },
  { category: 'messaging', patterns: [/\b(send|reply|post comment|send message|send email|forward|tweet|share)\b/] },
  { category: 'publishing', patterns: [/\b(publish|post|go live|deploy|release|make public|submit for review)\b/] },
  { category: 'authentication-change', patterns: [/\b(change|reset|update) (my |your )?(password|email|2fa|two factor)\b/, /\bdisable (2fa|two factor)\b/] },
  { category: 'form-submission', patterns: [/\b(submit|confirm|apply now|apply for|submit application|sign up|register|agree and continue|i agree)\b/] },
];

/**
 * Deterministically classifies whether an action is consequential based on visible text
 * (button label, link text, form context). Errs on the side of caution.
 */
export function classifyAction(...texts: Array<string | undefined | null>): ActionClassification {
  const text = normalizeText(texts.filter(Boolean).join(' '));
  const categories = new Set<ConsequentialCategory>();
  const reasons: string[] = [];
  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      const m = pattern.exec(text);
      if (m) {
        categories.add(rule.category);
        reasons.push(`"${m[0]}" suggests ${rule.category}`);
        break;
      }
    }
  }
  return { consequential: categories.size > 0, categories: [...categories], reasons };
}

export interface ApprovalRequest {
  id: string;
  action: string;
  target: string;
  url?: string;
  categories: ConsequentialCategory[];
  reasons: string[];
  details?: Record<string, unknown>;
}

export type ApprovalHandler = (request: ApprovalRequest) => boolean | Promise<boolean>;
export type ApprovalMode = 'deny' | 'prompt' | 'allow';

export interface ApprovalRecord extends ApprovalRequest {
  time: string;
  approved: boolean;
  decidedBy: 'policy' | 'handler' | 'grant';
}

/**
 * Human-approval gate for consequential actions.
 *
 * - `deny` (default): consequential actions are refused unless a one-off grant exists.
 * - `prompt`: the configured handler decides (e.g. CLI prompt, dashboard, chat confirmation).
 * - `allow`: everything is permitted (only for fully trusted automation).
 */
export class ApprovalManager {
  private readonly grants = new Map<string, number>();
  readonly history: ApprovalRecord[] = [];

  constructor(
    private mode: ApprovalMode = 'deny',
    private handler?: ApprovalHandler,
  ) {}

  setMode(mode: ApprovalMode): void {
    this.mode = mode;
  }

  getMode(): ApprovalMode {
    return this.mode;
  }

  setHandler(handler: ApprovalHandler | undefined): void {
    this.handler = handler;
  }

  /**
   * Pre-authorises consequential actions of a category (e.g. "form-submission") for a number of uses.
   * Useful for workflows where the developer has explicitly authorised a specific step.
   */
  grant(category: ConsequentialCategory | '*', uses = 1): void {
    this.grants.set(category, (this.grants.get(category) ?? 0) + uses);
  }

  private consumeGrant(categories: ConsequentialCategory[]): boolean {
    for (const c of [...categories, '*' as const]) {
      const n = this.grants.get(c) ?? 0;
      if (n > 0) {
        if (n === 1) this.grants.delete(c);
        else this.grants.set(c, n - 1);
        return true;
      }
    }
    return false;
  }

  /** Resolves to true if approved; never throws. */
  async request(input: Omit<ApprovalRequest, 'id'>): Promise<boolean> {
    const request: ApprovalRequest = { id: createId('approval'), ...input };
    let approved: boolean;
    let decidedBy: ApprovalRecord['decidedBy'] = 'policy';
    if (this.consumeGrant(request.categories)) {
      approved = true;
      decidedBy = 'grant';
    } else if (this.mode === 'allow') approved = true;
    else if (this.mode === 'prompt' && this.handler) {
      decidedBy = 'handler';
      try {
        approved = (await this.handler(request)) === true;
      } catch {
        approved = false;
      }
    } else approved = false;
    this.history.push({ ...request, time: new Date().toISOString(), approved, decidedBy });
    if (this.history.length > 1000) this.history.shift();
    return approved;
  }

  /** Throws ApprovalRequiredError unless the action is approved. */
  async require(input: Omit<ApprovalRequest, 'id'>): Promise<void> {
    if (!(await this.request(input))) {
      throw new ApprovalRequiredError(
        `Action "${input.action}" on "${input.target}" requires human approval (${input.categories.join(', ') || 'consequential'})`,
        {
          details: { action: input.action, target: input.target, categories: input.categories, reasons: input.reasons },
          hint: 'Set security.approval.mode to "prompt" with an onApprovalRequired handler, or grant the category explicitly via approvals.grant().',
        },
      );
    }
  }
}
