#!/usr/bin/env node
/**
 * BashirWeb postinstall — version recommendation
 *
 * Fetches the latest 4 published versions from the npm registry and
 * recommends the best one to install. Runs silently on install and only
 * prints a helpful recommendation (no errors if offline or registry
 * is unreachable).
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGE_NAME = 'bashirweb';
const REGISTRY_URL = `https://registry.npmjs.org/${PACKAGE_NAME}`;
const CACHE_FILE = join(__dirname, '..', '.bashirweb-version-cache.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/** Reads a cached response if fresh. */
function readCache() {
  try {
    const raw = JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
    if (Date.now() - raw.fetchedAt < CACHE_TTL_MS) return raw.data;
  } catch {
    // No cache or stale — proceed to fetch
  }
  return null;
}

/** Writes the response to cache. */
function writeCache(data) {
  try {
    mkdirSync(dirname(CACHE_FILE), { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify({ data, fetchedAt: Date.now() }));
  } catch {
    // Cache is best-effort — ignore write failures
  }
}

/** Fetches the registry metadata (with a short timeout). */
async function fetchRegistry() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetch(REGISTRY_URL, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const json = await res.json();
    return json;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Compares two semver strings. Returns positive if a > b. */
function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/** Gets the installed version from package.json. */
function getInstalledVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));
    return pkg.version;
  } catch {
    return null;
  }
}

/** Formats the recommendation output. */
function formatRecommendation(versions, installed, distTags) {
  const sorted = [...versions].sort(compareSemver).reverse();
  const latest4 = sorted.slice(0, 4);
  const latest = distTags?.latest ?? latest4[0];
  const recommended = installed && compareSemver(installed, latest) >= 0 ? installed : latest;

  const lines = [];
  lines.push('');
  lines.push('┌──────────────────────────────────────────────────────────┐');
  lines.push('│              BashirWeb — Install Recommendation            │');
  lines.push('├──────────────────────────────────────────────────────────┤');
  lines.push(`│ Installed:     ${(installed ?? 'unknown').padEnd(38)}│`);
  lines.push(`│ Latest:        ${(latest ?? 'unknown').padEnd(38)}│`);
  lines.push(`│ Recommended:   ${(recommended ?? 'unknown').padEnd(38)}│`);
  lines.push('├──────────────────────────────────────────────────────────┤');
  lines.push('│ Latest 4 versions:                                       │');
  for (const v of latest4) {
    const marker = v === recommended ? ' ★ recommended' : '';
    lines.push(`│   ${v.padEnd(38)}${marker}│`);
  }
  lines.push('└──────────────────────────────────────────────────────────┘');
  lines.push('');

  if (recommended && recommended !== installed) {
    lines.push(`→ You are on ${installed}. To install the recommended version ${recommended}:`);
    lines.push(`  npm install ${PACKAGE_NAME}@${recommended}`);
    lines.push('');
  } else if (installed) {
    lines.push(`✓ You are on the recommended version ${installed}.`);
    lines.push('');
  }

  lines.push('Docs:  https://github.com/CodingWithBashir/BashirWeb');
  lines.push('Help:  bashirweb help');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  // Skip if this is a dev install (running from source, not installed from npm)
  if (!process.env.npm_config_production) return;

  // Try cache first
  let registry = readCache();
  if (!registry) {
    registry = await fetchRegistry();
    if (registry) writeCache(registry);
  }

  if (!registry || !registry.versions) return;

  const versions = Object.keys(registry.versions);
  const distTags = registry['dist-tags'];
  const installed = getInstalledVersion();

  if (versions.length === 0) return;

  process.stdout.write(formatRecommendation(versions, installed, distTags));
}

main().catch(() => {
  // Never fail the install — this is a best-effort recommendation
});
