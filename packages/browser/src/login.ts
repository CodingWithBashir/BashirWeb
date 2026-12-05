import { InteractionError, ValidationError } from '@dream_engine/core';
import type { BashirPage } from './page.js';

/**
 * Kinds of CAPTCHA challenges BashirWeb can detect during a login flow.
 *
 * Detection is intentionally limited to recognising well-known challenge widgets so
 * BashirWeb can hand the challenge to the authorised user. BashirWeb never solves a
 * CAPTCHA automatically — that would be CAPTCHA bypass, which this project refuses to do.
 */
export type CaptchaKind = 'recaptcha' | 'hcaptcha' | 'turnstile' | 'image' | 'unknown';

/** A CAPTCHA challenge detected on the page, passed to the `onCaptcha` handoff. */
export interface CaptchaChallenge {
  kind: CaptchaKind;
  /** A selector that locates the challenge widget on the page. */
  selector: string;
  /** A human-readable description of the detected challenge. */
  description: string;
}

export interface LoginOptions {
  /** The login page URL to navigate to. */
  url: string;
  /** The username / email to submit, authorised by the caller for this account. */
  username: string;
  /** The password to submit, authorised by the caller for this account. Held in memory only. */
  password: string;
  /** CSS selector for the username/email field. Auto-detected when omitted. */
  usernameField?: string;
  /** CSS selector for the password field. Auto-detected when omitted. */
  passwordField?: string;
  /** CSS selector for the submit button/control. Auto-detected (or Enter) when omitted. */
  submit?: string;
  /** How to submit the form. Default `'click'`. */
  submitWith?: 'click' | 'enter';
  /** CSS selector that is present only after a successful login. Auto-detected when omitted. */
  success?: string;
  /** URL (exact or prefix) to wait for after a successful login. */
  successUrl?: string;
  /**
   * Called when a CAPTCHA challenge is detected during the login.
   *
   * This is a **human-in-the-loop handoff**: the authorised user, who is present at the
   * browser and authenticated to the site, solves the challenge themselves, then resolves
   * this callback and the login continues. BashirWeb never solves CAPTCHAs automatically.
   *
   * If a CAPTCHA is detected and no handler is provided, the login fails with a clear
   * error rather than attempting to bypass the challenge.
   */
  onCaptcha?: (challenge: CaptchaChallenge) => void | Promise<void>;
  /** Overall login timeout in milliseconds. Default 30000. */
  timeout?: number;
}

export interface LoginResult {
  /** Whether the login appears to have succeeded. */
  success: boolean;
  /** The final URL after the login attempt. */
  url: string;
  /** Whether navigation moved away from the login URL. */
  leftLoginPage: boolean;
  /** Number of CAPTCHA handoffs that occurred. */
  captchas: number;
  /** How the form was submitted. */
  method: 'form' | 'unknown';
}

/** Well-known CAPTCHA widget selectors, ordered most-specific first. */
const CAPTCHA_PATTERNS: Array<{ kind: CaptchaKind; selectors: string[]; description: string }> = [
  {
    kind: 'recaptcha',
    selectors: ['iframe[title*="recaptcha" i]', '.g-recaptcha', 'iframe[src*="recaptcha" i]', '[data-sitekey][data-sitekey]'],
    description: 'a reCAPTCHA challenge',
  },
  {
    kind: 'hcaptcha',
    selectors: ['iframe[title*="hcaptcha" i]', '.h-captcha', 'iframe[src*="hcaptcha" i]'],
    description: 'an hCaptcha challenge',
  },
  {
    kind: 'turnstile',
    selectors: ['iframe[title*="turnstile" i]', '.cf-turnstile', 'iframe[src*="challenges.cloudflare" i]'],
    description: 'a Cloudflare Turnstile challenge',
  },
  {
    kind: 'image',
    selectors: ['img[alt*="captcha" i]', 'img[src*="captcha" i]', '[class*="captcha" i]', '[id*="captcha" i]', 'input[name*="captcha" i]'],
    description: 'an image/text CAPTCHA',
  },
];

/** Candidate selectors for the password field, most-specific first. */
const PASSWORD_SELECTORS = [
  'input[type="password"]',
  'input[autocomplete="current-password"]',
  'input[autocomplete="new-password"]',
  'input[name*="password" i]',
  'input[id*="password" i]',
];

/** Candidate selectors for the username/email field, most-specific first. */
const USERNAME_SELECTORS = [
  'input[type="email"]',
  'input[autocomplete="username"]',
  'input[name*="user" i]',
  'input[name*="email" i]',
  'input[name*="login" i]',
  'input[id*="user" i]',
  'input[id*="email" i]',
  'input[type="text"]',
];

/** Candidate selectors for the submit control, most-specific first. */
const SUBMIT_SELECTORS = ['button[type="submit"]', 'input[type="submit"]', '[type="submit"]'];

/** Returns true when the selector matches a visible element, swallowing selector errors. */
async function visible(page: BashirPage, selector: string): Promise<boolean> {
  try {
    return await page.locator(selector).isVisible();
  } catch {
    return false;
  }
}

/** Detects a CAPTCHA challenge on the page, or returns null. */
async function detectCaptcha(page: BashirPage): Promise<CaptchaChallenge | null> {
  for (const pattern of CAPTCHA_PATTERNS) {
    for (const selector of pattern.selectors) {
      if (await visible(page, selector)) {
        return { kind: pattern.kind, selector, description: pattern.description };
      }
    }
  }
  return null;
}

/** Resolves the password field selector, auto-detecting when not given. */
async function resolvePasswordField(page: BashirPage, given?: string): Promise<string> {
  if (given) return given;
  for (const selector of PASSWORD_SELECTORS) {
    if (await visible(page, selector)) return selector;
  }
  throw new ValidationError('Could not find a password field on the login page. Pass `passwordField` with a CSS selector.');
}

/** Resolves the username/email field selector, auto-detecting when not given. */
async function resolveUsernameField(page: BashirPage, given?: string): Promise<string> {
  if (given) return given;
  for (const selector of USERNAME_SELECTORS) {
    if (await visible(page, selector)) return selector;
  }
  throw new ValidationError('Could not find a username/email field on the login page. Pass `usernameField` with a CSS selector.');
}

/** Resolves the submit control selector, auto-detecting when not given. Returns null to use Enter. */
async function resolveSubmit(page: BashirPage, given?: string): Promise<string | null> {
  if (given) return given;
  for (const selector of SUBMIT_SELECTORS) {
    if (await visible(page, selector)) return selector;
  }
  return null;
}

/**
 * Logs into a site using credentials the caller has authorised, on a `BashirPage`.
 *
 * Navigates to `options.url`, fills the username/password, submits the form, and waits
 * for the login to complete. If a CAPTCHA challenge is detected, it is handed to the
 * caller's `onCaptcha` callback — the authorised user solves it in the browser — and the
 * login continues. BashirWeb never solves CAPTCHAs automatically.
 *
 * Credentials are held in memory for the duration of the call only; the returned
 * `LoginResult` never contains the password, and the value is not written to BashirWeb's
 * own traces or logs.
 */
export async function loginTo(page: BashirPage, options: LoginOptions): Promise<LoginResult> {
  if (!options.url) throw new ValidationError('login: `url` is required');
  if (!options.username) throw new ValidationError('login: `username` is required');
  if (!options.password) throw new ValidationError('login: `password` is required');

  const timeout = options.timeout ?? 30_000;
  const deadline = Date.now() + timeout;

  const nav = await page.goto(options.url);
  const loginUrl = nav.url;
  const passwordField = await resolvePasswordField(page, options.passwordField);
  const usernameField = await resolveUsernameField(page, options.usernameField);
  const submitSelector = await resolveSubmit(page, options.submit);

  // Fill the form. `locator.fill` sends the value straight to the browser and emits only the
  // selector to BashirWeb's events, so the password is not recorded in BashirWeb's traces.
  await page.locator(usernameField).fill(options.username);
  await page.locator(passwordField).fill(options.password);

  // Submit (login submission is authentication, not a consequential action, so no approval gate).
  if (options.submitWith === 'enter' || !submitSelector) {
    await page.locator(passwordField).press('Enter');
  } else {
    await page.locator(submitSelector).click();
  }

  let captchas = 0;

  for (;;) {
    // CAPTCHA handoff (human-in-the-loop, never automated).
    const challenge = await detectCaptcha(page);
    if (challenge) {
      if (!options.onCaptcha) {
        throw new InteractionError(
          `A ${challenge.description} was detected during login, but no \`onCaptcha\` handler was provided. ` +
            `BashirWeb does not solve CAPTCHAs automatically. Provide an \`onCaptcha\` callback so the ` +
            `authorised user can solve the challenge in the browser, then resolve the callback to continue.`,
          { details: { kind: challenge.kind, selector: challenge.selector } },
        );
      }
      captchas++;
      await options.onCaptcha(challenge);
      // The user has solved the challenge; keep waiting for completion below.
    }

    // Completion check.
    let complete = false;
    if (options.successUrl) {
      const url = page.url();
      complete = url === options.successUrl || url.startsWith(options.successUrl);
    } else if (options.success) {
      complete = await visible(page, options.success);
    } else {
      const url = page.url();
      complete = url !== loginUrl && !url.startsWith(loginUrl);
    }

    if (complete) {
      return { success: true, url: page.url(), leftLoginPage: page.url() !== loginUrl, captchas, method: 'form' };
    }

    if (Date.now() >= deadline) {
      return { success: false, url: page.url(), leftLoginPage: page.url() !== loginUrl, captchas, method: 'form' };
    }

    // Wait briefly and re-check (covers navigation and post-CAPTCHA re-renders).
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: 250 });
    } catch {
      // Page may still be navigating; continue polling.
    }
    await page.mainFrame().waitForTimeout(200);
  }
}
