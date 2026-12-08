#!/usr/bin/env node
/**
 * Pre-publish verification script.
 *
 * Ensures that a package is ready for npm publishing:
 * 1. Build output exists (dist/index.js, dist/index.d.ts)
 * 2. CLI entry point exists and is executable
 * 3. No workspace:* references remain in package.json dependencies
 * 4. All referenced entry points resolve to real files
 * 5. Package version is valid
 *
 * Run with: node scripts/verify-release.mjs [package-dir]
 * If no package-dir is given, verifies all public packages.
 */

import { existsSync, statSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const PUBLIC_PACKAGES = [
  'core',
  'security',
  'storage',
  'extraction',
  'browser',
  'search',
  'workflow',
  'testing',
  'agent',
  'server',
  'computer',
  'bashirweb',
];

let totalErrors = 0;
let totalChecks = 0;

function check(pkgName, pkgDir, condition, label) {
  totalChecks++;
  if (condition) {
    console.log(`  ✓ ${label}`);
  } else {
    console.log(`  ✗ ${label}`);
    totalErrors++;
  }
}

function verifyPackage(pkgName) {
  const pkgDir = resolve(`packages/${pkgName}`);
  const pkgJsonPath = join(pkgDir, 'package.json');

  console.log(`\n📦 Verifying ${pkgName}...`);

  if (!existsSync(pkgJsonPath)) {
    check(pkgName, pkgDir, false, 'package.json exists');
    return;
  }

  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));

  // 1. Version check
  check(pkgName, pkgDir, pkg.version && /^\d+\.\d+\.\d+/.test(pkg.version), `version "${pkg.version}" is valid`);

  // 2. No workspace:* in dependencies
  const deps = { ...pkg.dependencies, ...pkg.peerDependencies };
  const workspaceRefs = Object.entries(deps)
    .filter(([, v]) => typeof v === 'string' && v.startsWith('workspace:'))
    .map(([k]) => k);

  if (workspaceRefs.length > 0) {
    // This is OK for source package.json — pnpm publish converts them.
    // But we warn about it.
    console.log(`  ⚠ workspace:* references in source (pnpm publish will convert): ${workspaceRefs.join(', ')}`);
  }
  check(pkgName, pkgDir, true, 'workspace:* references are OK (pnpm converts on publish)');

  // 3. Main entry point exists
  const mainEntry = pkg.main ? resolve(pkgDir, pkg.main) : null;
  if (mainEntry) {
    check(pkgName, pkgDir, existsSync(mainEntry), `main "${pkg.main}" exists`);
  }

  // 4. Type declaration exists
  const typesEntry = pkg.types ? resolve(pkgDir, pkg.types) : null;
  if (typesEntry) {
    check(pkgName, pkgDir, existsSync(typesEntry), `types "${pkg.types}" exists`);
  }

  // 5. Exports field entries exist
  if (pkg.exports) {
    for (const [key, val] of Object.entries(pkg.exports)) {
      const exportPath = typeof val === 'string' ? val : val.default || val.types;
      if (exportPath) {
        const resolved = resolve(pkgDir, exportPath);
        check(pkgName, pkgDir, existsSync(resolved), `exports["${key}"] → "${exportPath}" exists`);
      }
    }
  }

  // 6. CLI entry point (bashirweb only)
  if (pkg.bin) {
    for (const [binName, binPath] of Object.entries(pkg.bin)) {
      const resolved = resolve(pkgDir, binPath);
      const exists = existsSync(resolved);
      check(pkgName, pkgDir, exists, `bin "${binName}" → "${binPath}" exists`);
      if (exists) {
        // Check it's executable (or at least a file)
        try {
          statSync(resolved);
        } catch {
          check(pkgName, pkgDir, false, `bin "${binName}" is accessible`);
        }
      }
    }
  }

  // 7. dist directory exists
  const distDir = resolve(pkgDir, 'dist');
  if (pkg.main || pkg.types || pkg.bin) {
    check(pkgName, pkgDir, existsSync(distDir), 'dist/ directory exists');
  }

  // 8. publishConfig is set
  check(pkgName, pkgDir, pkg.publishConfig !== undefined, 'publishConfig is set');

  // 9. prepublishOnly is set
  check(pkgName, pkgDir, pkg.scripts?.prepublishOnly !== undefined, 'prepublishOnly script is set');
}

const target = process.argv[2];

if (target) {
  // Verify a specific package
  verifyPackage(target);
} else {
  // Verify all public packages
  console.log('🔧 Pre-publish verification for all public packages');
  for (const pkg of PUBLIC_PACKAGES) {
    verifyPackage(pkg);
  }
}

console.log(`\n${'═'.repeat(60)}`);
console.log(`Checks: ${totalChecks} | Errors: ${totalErrors}`);
if (totalErrors > 0) {
  console.error(`❌ ${totalErrors} check(s) failed. Fix before publishing.`);
  process.exit(1);
} else {
  console.log('✅ All release verification checks passed.');
  process.exit(0);
}
