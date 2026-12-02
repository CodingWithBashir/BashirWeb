#!/usr/bin/env node
// Runs every example against the bundled offline demo site and reports pass/fail.
// Usage: node scripts/run-examples.mjs [filter]
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const filter = process.argv[2] ?? '';
const files = readdirSync(join(root, 'examples'))
  .filter((f) => /^\d{2}-.*\.ts$/.test(f) && f.includes(filter))
  .sort();
let failed = 0;
for (const f of files) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--import', 'tsx', join('examples', f)], {
    cwd: root,
    env: { ...process.env, TSX_TSCONFIG_PATH: join(root, 'tsconfig.tests.json') },
    encoding: 'utf8',
    timeout: 180_000,
  });
  const ok = r.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${f} (${Date.now() - started}ms)`);
  if (!ok) console.log((r.stderr || r.stdout || String(r.error ?? '')).split('\n').slice(-20).join('\n'));
}
console.log(`\n${files.length - failed}/${files.length} examples passed`);
process.exit(failed ? 1 : 0);
