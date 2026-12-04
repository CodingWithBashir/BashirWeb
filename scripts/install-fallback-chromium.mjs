#!/usr/bin/env node
/**
 * Installs a fallback headless Chromium for environments where Playwright's browser CDN is unreachable
 * (restricted CI, sandboxes). It extracts the Chromium build shipped inside the `@sparticuz/chromium`
 * npm package (Linux x64/arm64 only) into `.cache/chromium/` and writes a manifest that the test setup
 * and examples read.
 *
 * Normal installations should use: npx playwright-core install chromium
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const outDir = join(root, '.cache', 'chromium');

if (process.platform !== 'linux') {
  console.error('The fallback Chromium is only available for Linux. Use "npx playwright-core install chromium" instead.');
  process.exit(1);
}

const require = createRequire(join(root, 'package.json'));
let pkgDir;
try {
  pkgDir = dirname(require.resolve('@sparticuz/chromium'));
  while (!existsSync(join(pkgDir, 'package.json')) || !existsSync(join(pkgDir, 'bin'))) {
    const parent = dirname(pkgDir);
    if (parent === pkgDir) throw new Error('package root not found');
    pkgDir = parent;
  }
} catch {
  console.error('@sparticuz/chromium is not installed. Run "pnpm install" first.');
  process.exit(1);
}
const binDir = join(pkgDir, 'bin');
mkdirSync(join(outDir, 'lib'), { recursive: true });

const exe = join(outDir, 'chromium');
if (!existsSync(exe)) {
  writeFileSync(exe, brotliDecompressSync(readFileSync(join(binDir, 'chromium.br'))));
  chmodSync(exe, 0o755);
}

for (const archive of readdirSync(binDir).filter((f) => f.endsWith('.tar.br') && f !== 'chromium.br')) {
  const tar = join(outDir, archive.replace(/\.br$/, ''));
  if (!existsSync(tar)) writeFileSync(tar, brotliDecompressSync(readFileSync(join(binDir, archive))));
  execFileSync('tar', ['-xf', tar, '-C', outDir]);
}

const libDirs = [join(outDir, 'lib'), outDir].filter((d) => existsSync(d));
const manifest = {
  executablePath: exe,
  ldLibraryPath: libDirs.join(':'),
  source: `@sparticuz/chromium@${JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version}`,
  installedAt: new Date().toISOString(),
};
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
writeFileSync(
  join(outDir, 'env.sh'),
  `export BASHIRWEB_CHROMIUM_PATH="${exe}"\nexport LD_LIBRARY_PATH="${manifest.ldLibraryPath}\${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"\n`,
);
console.log(`Fallback Chromium installed at ${exe}`);
console.log(`Run: source ${join(outDir, 'env.sh')}`);
