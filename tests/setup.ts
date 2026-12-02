/**
 * Test setup: points BashirWeb at a Chromium binary when Playwright's managed browsers are not installed.
 * Uses BASHIRWEB_CHROMIUM_PATH if set, otherwise the fallback installed by `pnpm setup:chromium-fallback`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const manifestPath = fileURLToPath(new URL('../.cache/chromium/manifest.json', import.meta.url));
if (!process.env.BASHIRWEB_CHROMIUM_PATH && existsSync(manifestPath)) {
  const m = JSON.parse(readFileSync(manifestPath, 'utf8')) as { executablePath: string; ldLibraryPath?: string };
  if (existsSync(m.executablePath)) {
    process.env.BASHIRWEB_CHROMIUM_PATH = m.executablePath;
    if (m.ldLibraryPath) process.env.LD_LIBRARY_PATH = [m.ldLibraryPath, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  }
}
