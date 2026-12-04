#!/usr/bin/env node
// Documentation checks (run with `pnpm run docs` after `pnpm build`):
//  1. coverage: every config key, environment variable, CLI command, agent tool, HTTP route,
//     page action and workflow step type is documented;
//  2. links: relative links and #anchors in README.md, docs/ and examples/README.md resolve;
//  3. code: every ```ts block (except ```ts fragment) in README.md and docs/ typechecks against the sources.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const problems = [];
const fail = (msg) => problems.push(msg);
let checks = 0;

const coreDist = join(root, 'packages/core/dist/index.js');
const cliDist = join(root, 'packages/bashirweb/dist/cli/main.js');
if (!existsSync(coreDist) || !existsSync(cliDist)) {
  console.error('check-docs: packages are not built. Run `pnpm build` first.');
  process.exit(2);
}

const docFiles = [
  'README.md',
  ...readdirSync(join(root, 'docs'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/${f}`),
];
if (existsSync(join(root, 'examples/README.md'))) docFiles.push('examples/README.md');
const docs = Object.fromEntries(docFiles.map((f) => [f, read(f)]));

function requireIn(file, needles, what) {
  const text = docs[file];
  if (text === undefined) return fail(`${file} is missing (needed to document ${what})`);
  for (const n of needles) {
    checks++;
    if (!text.includes(n)) fail(`${file}: ${what} "${n}" is not documented`);
  }
}

// ---- 1. Coverage --------------------------------------------------------------------------------

// Config keys: walk the real schema.
const { configSchema } = await import(pathToFileURL(coreDist).href);
const configKeys = [];
(function walk(schema, prefix) {
  const target = schema.inner ?? schema;
  if (target.kind === 'object' && target.shape) {
    for (const [k, v] of Object.entries(target.shape)) walk(v, prefix ? `${prefix}.${k}` : k);
  } else configKeys.push(prefix);
})(configSchema, '');
// A nested key may be documented through its parent object (e.g. `browser.viewport` = `{ width, height }`).
for (const key of configKeys) {
  checks++;
  const text = docs['docs/configuration.md'] ?? '';
  const parts = key.split('.');
  const documented = parts.some((_, i) => i >= 1 && text.includes(`\`${parts.slice(0, i + 1).join('.')}\``));
  if (!documented) fail(`docs/configuration.md: config key "${key}" is not documented`);
}

// Environment variables read anywhere in the sources.
const envVars = new Set();
for (const pkg of readdirSync(join(root, 'packages'))) {
  const src = join(root, 'packages', pkg, 'src');
  if (!existsSync(src)) continue;
  const files = readdirSync(src, { recursive: true }).filter((f) => String(f).endsWith('.ts'));
  for (const f of files) for (const m of readFileSync(join(src, String(f)), 'utf8').matchAll(/\bBASHIRWEB_[A-Z_]+[A-Z]\b/g)) envVars.add(m[0]);
}
requireIn(
  'docs/configuration.md',
  [...envVars].sort().map((v) => `\`${v}\``),
  'environment variable',
);

// CLI commands from the built help text.
const help = execFileSync(process.execPath, [cliDist, '--help'], { encoding: 'utf8' });
const commandSection = help.split('Commands:')[1]?.split('Global options:')[0] ?? '';
const commands = new Set();
for (const line of commandSection.split('\n')) {
  for (const part of line
    .trim()
    .split(/\s{2,}/)[0]
    ?.split(' | ') ?? []) {
    const words = part.trim().split(/\s+/);
    if (!words[0] || !/^[a-z]+$/.test(words[0])) continue;
    const cmd = words[1] && /^[a-z]+$/.test(words[1]) ? `${words[0]} ${words[1]}` : words[0];
    commands.add(cmd);
  }
}
const flags = new Set([...help.matchAll(/(--[a-z][a-z-]+)/g)].map((m) => m[1]));
requireIn(
  'docs/cli.md',
  [...commands].map((c) => `\`${c}`),
  'CLI command',
);
requireIn('docs/cli.md', [...flags], 'CLI flag');

// Agent tools.
const toolsSrc = read('packages/bashirweb/src/tools.ts');
const tools = [...toolsSrc.matchAll(/^\s+name: '([a-z_]+)',$/gm)].map((m) => m[1]);
if (tools.length < 10) fail(`expected to find agent tools in tools.ts, found ${tools.length}`);
requireIn(
  'docs/agents.md',
  tools.map((t) => `\`${t}\``),
  'agent tool',
);

// HTTP routes and page actions.
const serverSrc = read('packages/server/src/server.ts');
const routes = [...serverSrc.matchAll(/route\(\s*'(GET|POST|DELETE)',\s*'([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`);
if (routes.length < 10) fail(`expected to find HTTP routes in server.ts, found ${routes.length}`);
requireIn(
  'docs/server.md',
  routes.map((r) => `\`${r}\``),
  'HTTP route',
);
const actionsSrc = read('packages/bashirweb/src/page-actions.ts');
const actions = [...actionsSrc.matchAll(/^ {2}'?([a-zA-Z.]+)'?: \(/gm)].map((m) => m[1]);
if (actions.length < 20) fail(`expected to find page actions, found ${actions.length}`);
requireIn(
  'docs/server.md',
  actions.map((a) => `\`${a}\``),
  'page action',
);

// Workflow step types.
const { ACTION_TYPES, CONTROL_TYPES } = await import(pathToFileURL(join(root, 'packages/workflow/dist/index.js')).href);
requireIn(
  'docs/workflows.md',
  [...ACTION_TYPES, ...CONTROL_TYPES].map((t) => `\`${t}\``),
  'workflow step type',
);

// ---- 2. Links and anchors -----------------------------------------------------------------------

function slugs(markdown) {
  const out = new Set();
  const seen = new Map();
  const body = markdown.replace(/```[\s\S]*?```/g, '');
  for (const m of body.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const base = m[1]
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .trim()
      .replace(/\s/g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

for (const [file, text] of Object.entries(docs)) {
  const body = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  for (const m of body.matchAll(/\]\(([^)\s]+)\)/g)) {
    const href = m[1];
    if (/^(https?:|mailto:)/.test(href)) continue;
    checks++;
    const [path, anchor] = href.split('#');
    const targetFile = path ? relative(root, resolve(root, dirname(file), path)) : file;
    if (!existsSync(join(root, targetFile))) {
      fail(`${file}: broken link ${href}`);
      continue;
    }
    if (anchor && targetFile.endsWith('.md')) {
      const targetText = docs[targetFile] ?? read(targetFile);
      if (!slugs(targetText).has(anchor)) fail(`${file}: missing anchor #${anchor} in ${targetFile}`);
    }
  }
}

// Every docs page should be reachable from the README.
for (const f of docFiles.filter((f) => f.startsWith('docs/'))) {
  checks++;
  if (!docs['README.md'].includes(`(${f}`)) fail(`README.md does not link to ${f}`);
}

// ---- 3. Code blocks typecheck -------------------------------------------------------------------

const FRAGMENT_PRELUDE = `import type { BashirWeb, BashirPage, BrowserSession, ExtractedDocument, WorkflowDefinition, LocalModelClient } from 'bashirweb';
declare const bw: BashirWeb;
declare const page: BashirPage;
declare const session: BrowserSession;
declare const doc: ExtractedDocument;
declare const workflow: WorkflowDefinition;
declare const html: string;
declare const url: string;
declare const runId: string;
declare const ai: LocalModelClient;`;
const outDir = join(root, '.cache/docs-check');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const blocks = [];
for (const [file, text] of Object.entries(docs)) {
  if (file.startsWith('examples/')) continue; // the examples themselves are typechecked by `pnpm typecheck`
  for (const m of text.matchAll(/^```(ts|typescript)([^\n]*)\n([\s\S]*?)^```/gm)) {
    if (/\bnocheck\b/.test(m[2])) continue;
    const line = text.slice(0, m.index).split('\n').length;
    const name = `${file.replace(/[^a-z0-9]+/gi, '_')}_L${line}.ts`;
    if (/\bfragment\b/.test(m[2])) {
      // Fragments use common variables (bw, page, ...) declared by the prelude. The body is wrapped in an
      // async function so it may use await and shadow prelude names; imports are hoisted.
      const imports = [];
      const body = m[3].replace(/^import [\s\S]*?;\n/gm, (imp) => (imports.push(imp), '\n'));
      const prelude = FRAGMENT_PRELUDE.split('\n');
      writeFileSync(join(outDir, name), `${prelude.join('\n')}\n${imports.join('')}async function fragment(): Promise<void> {\n${body}}\nvoid fragment;\n`);
      // Map tsc line numbers back to the Markdown source.
      blocks.push({ name, file, line: line - prelude.length - imports.length - 1 });
    } else {
      writeFileSync(join(outDir, name), `${m[3]}\nexport {};\n`);
      blocks.push({ name, file, line });
    }
  }
}
writeFileSync(
  join(outDir, 'tsconfig.json'),
  JSON.stringify(
    {
      extends: '../../tsconfig.base.json',
      compilerOptions: {
        composite: false,
        noEmit: true,
        rootDir: '../..',
        types: ['node'],
        noUnusedLocals: false,
        paths: { bashirweb: ['../../packages/bashirweb/src/index.ts'], '@bashirweb/*': ['../../packages/*/src/index.ts'] },
      },
      include: ['./*.ts'],
    },
    null,
    2,
  ),
);
if (blocks.length) {
  const tsc = join(root, 'node_modules/typescript/bin/tsc');
  const r = spawnSync(process.execPath, [tsc, '-p', join(outDir, 'tsconfig.json'), '--pretty', 'false'], { encoding: 'utf8' });
  checks += blocks.length;
  if (r.status !== 0) {
    for (const l of `${r.stdout}${r.stderr}`.split('\n').filter((l) => l.includes('docs-check/'))) {
      const m = /docs-check\/([^(]+)\((\d+),\d+\): (.*)$/.exec(l);
      const b = m && blocks.find((x) => x.name === m[1]);
      fail(b ? `${b.file}:${b.line + Number(m[2])}: ${m[3]}` : l);
    }
    if (!problems.length) fail(`tsc failed:\n${r.stdout}${r.stderr}`);
  }
}

// ---- Report -------------------------------------------------------------------------------------

if (problems.length) {
  console.error(`check-docs: ${problems.length} problem(s) found in ${checks} checks:\n`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(
  `check-docs: OK. ${checks} checks: ${configKeys.length} config keys, ${envVars.size} env vars, ${commands.size} CLI commands, ` +
    `${tools.length} agent tools, ${routes.length} HTTP routes, ${actions.length} page actions, ${blocks.length} code blocks typechecked.`,
);
