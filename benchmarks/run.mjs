#!/usr/bin/env node
// Micro-benchmarks for the hot paths (run with `pnpm bench` after `pnpm build`).
// Everything runs locally: generated documents, the fixture HTML and, when available, a local Chromium.
// Numbers depend on the machine; use them to compare commits on the same hardware, not as absolutes.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = (pkg) => pathToFileURL(join(root, 'packages', pkg, 'dist/index.js')).href;
if (!existsSync(join(root, 'packages/bashirweb/dist/index.js'))) {
  console.error('bench: packages are not built. Run `pnpm build` first.');
  process.exit(2);
}
const { SqliteSearchIndex } = await import(dist('search'));
const { extractDocument, htmlToMarkdown } = await import(dist('extraction'));
const { classifyAction, NetworkPolicy } = await import(dist('security'));

const quick = process.argv.includes('--quick');
const results = [];

async function bench(name, iterations, fn, unit = 'op') {
  for (let i = 0; i < Math.min(3, iterations); i++) await fn(i); // warm-up
  const times = [];
  const started = performance.now();
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    await fn(i);
    times.push(performance.now() - t);
  }
  const total = performance.now() - started;
  times.sort((a, b) => a - b);
  const pct = (p) => times[Math.min(times.length - 1, Math.floor(p * times.length))];
  results.push({ name, iterations, opsPerSec: Math.round((iterations / total) * 1000), p50ms: +pct(0.5).toFixed(3), p95ms: +pct(0.95).toFixed(3), unit });
}

// ---- Search index -------------------------------------------------------------------------------
const words = 'solar wind hydro turbine panel grid storage battery energy power river dam inverter voltage demand supply forecast'.split(' ');
const text = (seed, n) => Array.from({ length: n }, (_, i) => words[(seed * 7 + i * 13) % words.length]).join(' ');
const dir = mkdtempSync(join(tmpdir(), 'bw-bench-'));
const index = new SqliteSearchIndex(join(dir, 'index.db'));
const docs = quick ? 300 : 2000;
await bench(
  `index.upsert (${docs} docs, ~400 words)`,
  docs,
  (i) => index.upsert({ url: `https://bench.example/${i}`, title: `Doc ${i} ${text(i, 4)}`, content: text(i, 400), source: 'bench' }),
  'doc',
);
await bench('index.query (2 terms)', quick ? 200 : 1000, (i) => index.query(`${words[i % words.length]} ${words[(i + 3) % words.length]}`, { limit: 10 }));
await bench('index.query (phrase + site: + exclusion)', quick ? 200 : 1000, () => index.query('"solar wind" -river site:bench.example', { limit: 10 }));
await index.close();
rmSync(dir, { recursive: true, force: true });

// ---- Extraction ---------------------------------------------------------------------------------
const article = readFileSync(join(root, 'tests/fixtures/site/articles/solar.html'), 'utf8');
const table = readFileSync(join(root, 'tests/fixtures/site/table.html'), 'utf8');
await bench('extractDocument (article)', quick ? 200 : 1000, () => extractDocument(article, { url: 'https://bench.example/solar' }));
await bench('extractDocument (tables)', quick ? 200 : 1000, () => extractDocument(table, { url: 'https://bench.example/table' }));
await bench('htmlToMarkdown (article)', quick ? 200 : 1000, () => htmlToMarkdown(article, { url: 'https://bench.example/solar' }));

// ---- Security checks ----------------------------------------------------------------------------
const policy = new NetworkPolicy({ allowPrivateNetwork: false });
const hosts = ['example.com', '169.254.169.254', '10.0.0.1', '0x7f.1', '[::ffff:127.0.0.1]', 'metadata.google.internal'];
await bench('NetworkPolicy.checkHost', quick ? 5000 : 50000, (i) => policy.checkHost(hosts[i % hosts.length]));
const labels = ['Place order', 'Read more', 'Delete account', 'Next page', 'Send message', 'Submit application'];
await bench('classifyAction', quick ? 5000 : 50000, (i) => classifyAction(labels[i % labels.length]));

// ---- Browser (optional) -------------------------------------------------------------------------
const manifest = join(root, '.cache/chromium/manifest.json');
if (!process.env.BASHIRWEB_CHROMIUM_PATH && existsSync(manifest)) {
  const m = JSON.parse(readFileSync(manifest, 'utf8'));
  if (m.executablePath) process.env.BASHIRWEB_CHROMIUM_PATH = m.executablePath;
  if (m.ldLibraryPath) process.env.LD_LIBRARY_PATH = [m.ldLibraryPath, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
}
let browserNote = '';
try {
  const { BashirWeb } = await import(dist('bashirweb'));
  const bwDir = mkdtempSync(join(tmpdir(), 'bw-bench-browser-'));
  const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: bwDir }, logging: { level: 'error' } } }).initialize();
  try {
    const html = `<!doctype html><title>Bench</title><main><h1>Bench</h1>${Array.from({ length: 30 }, (_, i) => `<label>Field ${i}<input name="f${i}"></label>`).join('')}<button>Save</button></main>`;
    const page = await bw.openPage();
    await bench('page.setContent (30 fields)', quick ? 10 : 50, () => page.setContent(html));
    await bench('smart.find by label', quick ? 20 : 100, (i) => page.smart.find(`Field ${i % 30}`));
    await bench('smart.fill by label', quick ? 20 : 100, (i) => page.smart.fill(`Field ${i % 30}`, 'x'));
    await bench('page.screenshot (viewport)', quick ? 5 : 20, () => page.screenshot());
    await bench('visual.getVisibleElements', quick ? 10 : 50, () => page.visual.getVisibleElements({ interactiveOnly: true }));
    await page.close();
  } finally {
    await bw.shutdown();
    rmSync(bwDir, { recursive: true, force: true });
  }
} catch (error) {
  browserNote = `browser benchmarks skipped: ${String(error?.message ?? error).split('\n')[0]}`;
}

// ---- Report -------------------------------------------------------------------------------------
if (process.argv.includes('--json')) console.log(JSON.stringify({ node: process.version, platform: process.platform, results, browserNote }, null, 2));
else {
  console.log(`BashirWeb benchmarks: node ${process.version}, ${process.platform}/${process.arch}${quick ? ' (quick)' : ''}\n`);
  const w = Math.max(...results.map((r) => r.name.length));
  console.log(`${'benchmark'.padEnd(w)}  ${'ops/s'.padStart(9)}  ${'p50 ms'.padStart(9)}  ${'p95 ms'.padStart(9)}`);
  for (const r of results)
    console.log(`${r.name.padEnd(w)}  ${String(r.opsPerSec).padStart(9)}  ${String(r.p50ms).padStart(9)}  ${String(r.p95ms).padStart(9)}`);
  if (browserNote) console.log(`\n${browserNote}`);
}
