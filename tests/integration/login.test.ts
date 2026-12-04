import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InteractionError, loginTo, type BashirPage } from 'bashirweb';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;

beforeAll(async () => {
  fx = await startFixtureServer();
  env = await createTestBw({ security: { uploads: { allowedDirs: [] } } });
});

afterAll(async () => {
  await env?.cleanup();
  await fx?.close();
});

describe('login (credential-based, human-in-the-loop CAPTCHA)', () => {
  it('logs in with auto-detected fields and waits for the success URL', async () => {
    const { result, page } = await env.bw.login({
      url: `${fx.url}/login.html`,
      username: 'user@example.com',
      password: 's3cret-pass',
      successUrl: `${fx.url}/dashboard.html`,
      timeout: 10_000,
    });
    expect(result.success).toBe(true);
    expect(result.captchas).toBe(0);
    expect(result.leftLoginPage).toBe(true);
    expect(result.url).toContain('/dashboard.html');
    // The password must never appear in the result.
    expect(JSON.stringify(result)).not.toContain('s3cret-pass');
    await page.close();
  }, 30_000);

  it('logs in with explicit field selectors and a success selector', async () => {
    const { result, page } = await env.bw.login({
      url: `${fx.url}/login.html`,
      username: 'user@example.com',
      password: 's3cret-pass',
      usernameField: '#email',
      passwordField: '#password',
      submit: 'button[type="submit"]',
      success: '#logged-in',
      timeout: 10_000,
    });
    expect(result.success).toBe(true);
    expect(result.captchas).toBe(0);
    await page.close();
  }, 30_000);

  it('hands a CAPTCHA to the authorised user and continues after they solve it', async () => {
    let challengeKind: string | null = null;
    const page: BashirPage = await env.bw.openPage();
    const result = await loginTo(page, {
      url: `${fx.url}/login-captcha.html`,
      username: 'user@example.com',
      password: 's3cret-pass',
      successUrl: `${fx.url}/dashboard.html`,
      timeout: 10_000,
      onCaptcha: async (challenge) => {
        challengeKind = challenge.kind;
        // The authorised user solves the challenge in the browser, then we continue.
        await page.locator('#solve-captcha').click();
      },
    });
    expect(challengeKind).not.toBeNull();
    expect(result.success).toBe(true);
    expect(result.captchas).toBe(1);
    expect(result.url).toContain('/dashboard.html');
    await page.close();
  }, 30_000);

  it('fails clearly when a CAPTCHA is detected with no onCaptcha handler (no bypass)', async () => {
    await expect(
      env.bw.login({
        url: `${fx.url}/login-captcha.html`,
        username: 'user@example.com',
        password: 's3cret-pass',
        successUrl: `${fx.url}/dashboard.html`,
        timeout: 10_000,
      }),
    ).rejects.toThrow(InteractionError);
  }, 30_000);

  it('returns success=false on timeout when the login never completes', async () => {
    const { result, page } = await env.bw.login({
      url: `${fx.url}/login.html`,
      username: 'user@example.com',
      password: 'wrong-password',
      // No success signal and the page stays on the login URL in this fixture only if
      // submit is disabled — use a very short timeout against a non-navigating target.
      success: '#nonexistent-element',
      timeout: 1_500,
    });
    expect(result.success).toBe(false);
    expect(result.captchas).toBe(0);
    await page.close();
  }, 30_000);
});
