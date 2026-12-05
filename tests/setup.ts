/**
 * Test setup: points BashirWeb at a Chromium binary when Playwright's managed browsers are not installed.
 * Resolution order:
 *   1. BASHIRWEB_CHROMIUM_PATH (explicit env override)
 *   2. The fallback installed by `pnpm setup:chromium-fallback` (.cache/chromium/manifest.json)
 *   3. A system-installed Chromium/Chrome on PATH or in well-known locations (no extra libs needed)
 *
 * BashirWeb depends on playwright-core (not the playwright package), so Playwright's managed
 * browsers are typically absent. These fallbacks let the browser-based integration tests run
 * without downloading from the Playwright CDN.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function setChromium(executablePath: string, ldLibraryPath?: string): void {
  process.env.BASHIRWEB_CHROMIUM_PATH = executablePath;
  if (ldLibraryPath) {
    process.env.LD_LIBRARY_PATH = [ldLibraryPath, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  }
}

// 1. Explicit override wins.
if (!process.env.BASHIRWEB_CHROMIUM_PATH) {
  // 2. Fallback bundle installed by `pnpm setup:chromium-fallback`.
  const manifestPath = fileURLToPath(new URL('../.cache/chromium/manifest.json', import.meta.url));
  if (existsSync(manifestPath)) {
    try {
      const m = JSON.parse(readFileSync(manifestPath, 'utf8')) as { executablePath: string; ldLibraryPath?: string };
      if (existsSync(m.executablePath)) {
        setChromium(m.executablePath, m.ldLibraryPath);
      }
    } catch {
      // manifest is malformed; fall through to system Chromium detection
    }
  }
}

// 3. Last resort: a system-installed Chromium or Chrome. System binaries link against the
//    platform's shared libraries, so no custom LD_LIBRARY_PATH is required.
if (!process.env.BASHIRWEB_CHROMIUM_PATH) {
  const candidates = [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  const found = candidates.find((p) => existsSync(p));
  if (found) setChromium(found);
}
