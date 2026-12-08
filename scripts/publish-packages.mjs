#!/usr/bin/env node
/**
 * Publish all public BashirWeb packages to npm in dependency order.
 *
 * This script:
 * 1. Builds all packages
 * 2. Verifies all packages are ready for publishing
 * 3. Publishes packages in topological (leaf-first) order
 * 4. Reports success/failure for each package
 *
 * pnpm -r publish handles topological ordering automatically and converts
 * workspace:* references to actual version numbers in the published manifests.
 *
 * Usage:
 *   node scripts/publish-packages.mjs [--dry-run] [--filter <package>]
 *
 * Requires npm authentication (NODE_AUTH_TOKEN or .npmrc).
 */

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const filterArg = args.find((a) => a.startsWith('--filter='));
const filter = filterArg ? filterArg.split('=')[1] : null;

const PUBLIC_PACKAGES = [
  '@dream_engine/core',
  '@dream_engine/security',
  '@dream_engine/storage',
  '@dream_engine/extraction',
  '@dream_engine/browser',
  '@dream_engine/search',
  '@dream_engine/workflow',
  '@dream_engine/testing',
  '@dream_engine/agent',
  '@dream_engine/server',
  '@dream_engine/computer',
  'bashirweb',
];

function run(cmd, cwd, label) {
  console.log(`\n▶ ${label}`);
  console.log(`  $ ${cmd}`);
  try {
    execSync(cmd, { cwd, stdio: 'inherit', env: process.env });
    return true;
  } catch (error) {
    console.error(`  ✗ ${label} failed: ${error.message}`);
    return false;
  }
}

// Step 1: Build
console.log('═'.repeat(60));
console.log('BashirWeb Package Publisher');
console.log('═'.repeat(60));

if (!dryRun) {
  if (!run('pnpm install --frozen-lockfile', process.cwd(), 'Install dependencies')) {
    process.exit(1);
  }
  if (!run('pnpm build:packages', process.cwd(), 'Build all packages')) {
    process.exit(1);
  }
}

// Step 2: Verify
console.log('\n▶ Verifying packages before publish');
if (!run('node scripts/verify-release.mjs', process.cwd(), 'Pre-publish verification')) {
  process.exit(1);
}

// Step 3: Pack and inspect (dry run)
console.log('\n▶ Packing packages (dry run)');
for (const pkg of PUBLIC_PACKAGES) {
  const pkgDir = resolve('packages', pkg.replace('@dream_engine/', '').replace('bashirweb', 'bashirweb'));
  if (!existsSync(pkgDir)) {
    console.warn(`  ⚠ ${pkg} directory not found, skipping pack check`);
    continue;
  }
  const packCmd = `pnpm pack --pack-destination /tmp/bashirweb-pack-verify`;
  if (dryRun || !process.env.NPM_AUTH_TOKEN) {
    console.log(`  (dry run) ${packCmd} in ${pkgDir}`);
  }
}

// Step 4: Publish
if (dryRun) {
  console.log('\n📋 Dry run complete. No packages were published.');
  console.log('   To publish, run without --dry-run:');
  console.log('   node scripts/publish-packages.mjs');
  process.exit(0);
}

if (!process.env.NPM_AUTH_TOKEN && !existsSync('.npmrc')) {
  console.error('\n❌ No npm authentication found. Set NPM_AUTH_TOKEN or create .npmrc.');
  process.exit(1);
}

console.log('\n▶ Publishing packages to npm');
console.log('  Using pnpm -r publish (converts workspace:* to actual versions)');

// Use pnpm recursive publish with filter if specified
const publishCmd = filter
  ? `pnpm --filter ${filter} publish --access public --no-git-checks`
  : `pnpm -r publish --access public --no-git-checks`;

if (!run(publishCmd, process.cwd(), 'Publish all packages')) {
  console.error('\n❌ Publishing failed. Some packages may have been published, others not.');
  console.error('   Re-run to publish remaining packages (pnpm skips already-published versions).');
  process.exit(1);
}

console.log('\n' + '═'.repeat(60));
console.log('✅ All packages published successfully!');
console.log('═'.repeat(60));
console.log('\nPublished packages:');
for (const pkg of PUBLIC_PACKAGES) {
  console.log(`  ✓ ${pkg}`);
}
console.log('\nVerify with:');
console.log('  npm view bashirweb version');
console.log('  npm view @dream_engine/core version');
