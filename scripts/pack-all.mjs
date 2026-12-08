#!/usr/bin/env node
/**
 * Pack all public packages into tarballs for inspection.
 *
 * Usage: node scripts/pack-all.mjs [--dest <dir>]
 */

import { execSync, mkdirSync } from 'node:child_process';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const destArg = args.find((a) => a.startsWith('--dest='));
const dest = destArg ? destArg.split('=')[1] : '/tmp/bashirweb-pack-verify';

mkdirSync(dest, { recursive: true });

const PUBLIC_PACKAGES = [
  { name: '@dream_engine/core', dir: 'packages/core' },
  { name: '@dream_engine/security', dir: 'packages/security' },
  { name: '@dream_engine/storage', dir: 'packages/storage' },
  { name: '@dream_engine/extraction', dir: 'packages/extraction' },
  { name: '@dream_engine/browser', dir: 'packages/browser' },
  { name: '@dream_engine/search', dir: 'packages/search' },
  { name: '@dream_engine/workflow', dir: 'packages/workflow' },
  { name: '@dream_engine/testing', dir: 'packages/testing' },
  { name: '@dream_engine/agent', dir: 'packages/agent' },
  { name: '@dream_engine/server', dir: 'packages/server' },
  { name: '@dream_engine/computer', dir: 'packages/computer' },
  { name: 'bashirweb', dir: 'packages/bashirweb' },
];

console.log('📦 Packing all public packages...\n');

let success = 0;
let failed = 0;

for (const { name, dir } of PUBLIC_PACKAGES) {
  const absDir = resolve(dir);
  console.log(`  Packing ${name}...`);
  try {
    execSync(`pnpm pack --pack-destination "${dest}"`, {
      cwd: absDir,
      stdio: 'inherit',
    });
    success++;
  } catch (error) {
    console.error(`  ✗ ${name} failed: ${error.message}`);
    failed++;
  }
}

console.log(`\n${'═'.repeat(60)}`);
console.log(`Packed: ${success} | Failed: ${failed}`);
console.log(`Tarballs in: ${dest}`);

if (failed > 0) {
  process.exit(1);
}
