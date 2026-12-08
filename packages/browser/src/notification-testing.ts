/**
 * Notification & Permission Testing — simulate and test browser notifications,
 * permissions (camera, microphone, geolocation, push), and permission prompts.
 */

import { ValidationError } from '@dream_engine/core';

export type PermissionType =
  | 'geolocation'
  | 'notifications'
  | 'camera'
  | 'microphone'
  | 'midi'
  | 'clipboard-read'
  | 'clipboard-write'
  | 'persistent-storage'
  | 'push';

export interface PermissionTestResult {
  permission: PermissionType;
  granted: boolean;
  denied: boolean;
  promptShown: boolean;
  /** Time to show prompt in ms. */
  promptTimeMs?: number;
  /** Error if any. */
  error?: string;
}

export interface NotificationTestResult {
  /** Notification title. */
  title: string;
  /** Notification body. */
  body: string;
  /** Whether the notification was displayed. */
  displayed: boolean;
  /** Whether the notification was dismissed. */
  dismissed: boolean;
  /** Timestamp when shown. */
  shownAt?: string;
  /** Timestamp when dismissed. */
  dismissedAt?: string;
  error?: string;
}

/**
 * Grants a permission in a browser context (via CDP).
 */
export async function grantPermission(
  context: { addInitScript: (fn: (...args: never[]) => unknown) => Promise<void> },
  permission: PermissionType,
): Promise<void> {
  const targetPermission = permission;
  await context.addInitScript(((p: PermissionType) => {
    // Override the permissions API
    const origQuery = navigator.permissions?.query.bind(navigator.permissions);
    if (origQuery) {
      navigator.permissions.query = (params: PermissionDescriptor) => {
        if (params.name === p) {
          return Promise.resolve({ state: 'granted', onchange: null } as PermissionStatus);
        }
        return origQuery(params);
      };
    }
    // Override notification permission
    if (p === 'notifications') {
      Object.defineProperty(navigator, 'permissions', {
        value: {
          query: () => Promise.resolve({ state: 'granted' } as PermissionStatus),
        },
        configurable: true,
      });
    }
    return true;
  }) as never);
}

/**
 * Tests whether a notification can be displayed.
 */
export async function testNotification(
  page: { evaluate: (fn: (...args: never[]) => unknown, arg?: unknown) => Promise<unknown>; waitForTimeout: (ms: number) => Promise<void> },
  title: string,
  body: string,
): Promise<NotificationTestResult> {
  const result: NotificationTestResult = { title, body, displayed: false, dismissed: false };

  try {
    // Check if notifications are supported and permitted
    const supported = await page.evaluate(() => 'Notification' in window);
    if (!supported) {
      result.error = 'Notifications not supported in this browser';
      return result;
    }

    const permission = await page.evaluate(() => { return Notification.permission; });
    if (permission !== 'granted') {
      // Request permission
      await page.evaluate(() => Notification.requestPermission());
    }

    // Show the notification
    const shownAt = new Date().toISOString();
    const notifTitle = title;
    const notifBody = body;
    await page.evaluate(((t: string, b: string) => {
      const n = new Notification(t, { body: b });
      const w = window as unknown as Record<string, unknown>;
      w.__notif_shown = true;
      w.__notification = n;
      return true;
    }) as unknown as (arg: { title: string; body: string }) => boolean, { title: notifTitle, body: notifBody });

    result.shownAt = shownAt;
    result.displayed = true;

    // Wait briefly to see if dismissed
    await page.waitForTimeout(100);

    const dismissed = await page.evaluate(() => { return (window as unknown as Record<string, unknown>).__notif_dismissed === true; }) as boolean;
    result.dismissed = dismissed;
    if (dismissed) result.dismissedAt = new Date().toISOString();
  } catch (error) {
    result.error = (error as Error).message;
  }

  return result;
}

/**
 * Tests a permission flow.
 */
export async function testPermission(
  context: { addInitScript: (fn: (...args: never[]) => unknown) => Promise<void> },
  page: { evaluate: (fn: (...args: never[]) => unknown, arg?: unknown) => Promise<unknown>; goto: (url: string) => Promise<unknown> },
  url: string,
  permission: PermissionType,
): Promise<PermissionTestResult> {
  const result: PermissionTestResult = { permission, granted: false, denied: false, promptShown: false };

  try {
    const startTime = Date.now();
    await grantPermission(context, permission);
    await page.goto(url);

    const state = await page.evaluate(((p: PermissionType) => {
      if (p === 'notifications') {
        return Notification.permission;
      }
      if ('permissions' in navigator) {
        return navigator.permissions.query({ name: p as PermissionName }).then((r: PermissionStatus) => r.state);
      }
      return 'unsupported';
    }) as (arg: PermissionType) => string | Promise<string>, permission);

    result.promptTimeMs = Date.now() - startTime;
    if (state === 'granted') result.granted = true;
    if (state === 'denied') result.denied = true;
    if (state === 'prompt') result.promptShown = true;
  } catch (error) {
    result.error = (error as Error).message;
  }

  return result;
}

export { ValidationError };
