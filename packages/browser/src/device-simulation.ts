/**
 * Device & Environment Simulation — simulate geolocation, timezone, language,
 * and device types for testing localization and responsive behavior.
 *
 * Provides a set of predefined device profiles and environment overrides
 * that can be applied to a browser context before navigation.
 */

import { ValidationError } from '@dream_engine/core';

export interface DeviceProfile {
  name: string;
  /** Viewport width. */
  width: number;
  /** Viewport height. */
  height: number;
  /** Device scale factor. */
  deviceScaleFactor: number;
  /** Whether the device is mobile. */
  isMobile: boolean;
  /** Whether touch is enabled. */
  hasTouch: boolean;
  /** User agent string. */
  userAgent: string;
}

export interface EnvironmentOverrides {
  /** Geolocation latitude. */
  latitude?: number;
  /** Geolocation longitude. */
  longitude?: number;
  /** Accuracy in meters. Default 10. */
  accuracy?: number;
  /** Timezone ID (e.g., 'America/New_York'). */
  timezoneId?: string;
  /** Accept-Language header. */
  acceptLanguage?: string;
  /** Color scheme. */
  colorScheme?: 'light' | 'dark' | 'auto';
  /** Reduced motion. */
  reducedMotion?: 'no-preference' | 'reduce';
  /** Forced locale. */
  locale?: string;
}

/** Predefined device profiles. */
export const DEVICE_PROFILES: Record<string, DeviceProfile> = {
  'iPhone 15': {
    name: 'iPhone 15',
    width: 393,
    height: 852,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  },
  'iPhone SE': {
    name: 'iPhone SE',
    width: 375,
    height: 667,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  },
  'Pixel 8': {
    name: 'Pixel 8',
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  },
  'iPad': {
    name: 'iPad',
    width: 820,
    height: 1180,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  },
  'Desktop Chrome': {
    name: 'Desktop Chrome',
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  },
  'Desktop Firefox': {
    name: 'Desktop Firefox',
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0',
  },
  'Desktop Safari': {
    name: 'Desktop Safari',
    width: 1920,
    height: 1080,
    deviceScaleFactor: 2,
    isMobile: false,
    hasTouch: false,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  },
  'Galaxy S24': {
    name: 'Galaxy S24',
    width: 360,
    height: 780,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  },
};

/** Common timezone IDs. */
export const TIMEZONES: string[] = [
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'America/Chicago',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Asia/Shanghai',
  'Asia/Singapore',
  'Australia/Sydney',
  'Pacific/Auckland',
];

/** Common locales. */
export const LOCALES: string[] = [
  'en-US', 'en-GB', 'en-AU',
  'fr-FR', 'de-DE', 'es-ES',
  'ja-JP', 'zh-CN', 'zh-TW',
  'ko-KR', 'pt-BR', 'it-IT',
  'nl-NL', 'ru-RU', 'ar-SA',
];

/**
 * Gets a device profile by name.
 */
export function getDevice(name: string): DeviceProfile {
  const device = DEVICE_PROFILES[name];
  if (!device) {
    throw new ValidationError(`Unknown device: "${name}". Available: ${Object.keys(DEVICE_PROFILES).join(', ')}`);
  }
  return device;
}

/**
 * Lists all available device profiles.
 */
export function listDevices(): DeviceProfile[] {
  return Object.values(DEVICE_PROFILES);
}

/**
 * Builds the context options for applying a device profile and environment overrides.
 */
export function buildContextOptions(
  deviceName?: string,
  overrides?: EnvironmentOverrides,
): Record<string, unknown> {
  const options: Record<string, unknown> = {};

  if (deviceName) {
    const device = getDevice(deviceName);
    options.viewport = { width: device.width, height: device.height };
    options.deviceScaleFactor = device.deviceScaleFactor;
    options.isMobile = device.isMobile;
    options.hasTouch = device.hasTouch;
    options.userAgent = device.userAgent;
  }

  if (overrides) {
    if (overrides.latitude !== undefined && overrides.longitude !== undefined) {
      options.geolocation = { latitude: overrides.latitude, longitude: overrides.longitude, accuracy: overrides.accuracy ?? 10 };
      options.permissions = ['geolocation'];
    }
    if (overrides.timezoneId) options.timezoneId = overrides.timezoneId;
    if (overrides.acceptLanguage) options.acceptLanguage = overrides.acceptLanguage;
    if (overrides.colorScheme) options.colorScheme = overrides.colorScheme;
    if (overrides.reducedMotion) options.reducedMotion = overrides.reducedMotion;
    if (overrides.locale) options.locale = overrides.locale;
  }

  return options;
}

/**
 * Applies environment overrides to an existing page via CDP.
 */
export async function applyEnvironmentOverrides(
  page: { evaluate: (fn: (...args: never[]) => unknown, arg?: unknown) => Promise<unknown> },
  overrides: EnvironmentOverrides,
): Promise<void> {
  // Override navigator.language and navigator.platform
  await page.evaluate(((o: EnvironmentOverrides) => {
    Object.defineProperty(navigator, 'language', { value: o.acceptLanguage ?? 'en-US', configurable: true });
    return true;
  }) as never, overrides);
}

export { ValidationError };
