/**
 * Packaged-install test: builds the production bundle the same way the Docker image does
 * (`pnpm --filter bashirweb deploy --prod`), then uses it from a separate consumer project
 * through `node_modules/bashirweb`, exactly like an application that installed the package.
 * Requires `pnpm build` first.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlaywrightEngineAdapter } from 'bashirweb';

const root = fileURLToPath(new URL('../..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'bw-e2e-'));
const deployDir = join(work, 'deploy');
const app = join(work, 'app');
const node = process.execPath;
// Browser checks run with the fallback binary (tests/setup.ts) or Playwright's managed Chromium; required in CI.
const hasBrowser = Boolean(process.env.BASHIRWEB_CHROMIUM_PATH ?? new PlaywrightEngineAdapter().executablePath('chromium')) || Boolean(process.env.CI);

function run(args: string[], cwd = app, env: Record<string, string> = {}) {
  const r = spawnSync(node, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120_000 });
  if (r.status !== 0) throw new Error(`node ${args.join(' ')} failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

beforeAll(() => {
  if (!existsSync(join(root, 'packages/bashirweb/dist/index.js'))) throw new Error('Run `pnpm build` before the e2e tests');
  execFileSync('pnpm', ['--filter', 'bashirweb', 'deploy', '--prod', deployDir], { cwd: root, stdio: 'pipe', timeout: 300_000 });
  mkdirSync(join(app, 'node_modules'), { recursive: true });
  symlinkSync(deployDir, join(app, 'node_modules', 'bashirweb'), 'dir');
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
}, 300_000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('packaged install', () => {
  it('ships only built ESM, type declarations and production dependencies', () => {
    const pkg = JSON.parse(readFileSync(join(deployDir, 'package.json'), 'utf8')) as { type: string; bin: Record<string, string> };
    expect(pkg.type).toBe('module');
    expect(existsSync(join(deployDir, pkg.bin['bashirweb']!))).toBe(true);
    expect(existsSync(join(deployDir, 'dist/index.d.ts'))).toBe(true);
    expect(existsSync(join(deployDir, 'src'))).toBe(false);
    const modules = readdirSync(join(deployDir, 'node_modules'));
    for (const dev of ['vitest', 'typescript', 'eslint', 'prettier', 'tsx', '@sparticuz']) expect(modules).not.toContain(dev);
    // No AI SDKs in the dependency tree.
    const pnpmStore = existsSync(join(deployDir, 'node_modules/.pnpm')) ? readdirSync(join(deployDir, 'node_modules/.pnpm')).join(' ') : '';
    for (const ai of ['openai@', '@anthropic-ai', '@google+generative-ai', '@google+genai']) expect(pnpmStore).not.toContain(ai);
  });

  it('runs the CLI from the installed package', () => {
    const version = run([join(deployDir, 'dist/cli/main.js'), 'version']).trim();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
    const config = JSON.parse(run([join(deployDir, 'dist/cli/main.js'), 'config', '--json'], app, { BASHIRWEB_DATA_DIR: join(work, 'cli-data') })) as {
      runtime: { dataDir: string };
    };
    expect(config.runtime.dataDir).toContain('cli-data');
  });

  it('typechecks a TypeScript consumer against the shipped declarations', () => {
    writeFileSync(
      join(app, 'consumer.ts'),
      `import { BashirWeb, defineConfig, extractDocument, type SearchResponse, type WorkflowDefinition } from 'bashirweb';
const config = defineConfig({ search: { mode: 'local' } });
const bw = new BashirWeb({ configFile: false, config });
const doc = extractDocument('<title>x</title><main><p>hello</p></main>');
const wf: WorkflowDefinition = { name: 'x', steps: [{ type: 'navigate', url: 'https://example.com' }] };
export async function search(): Promise<SearchResponse> {
  await bw.initialize();
  return bw.search(doc.title + wf.name, { mode: 'local' });
}
`,
    );
    writeFileSync(
      join(app, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2023',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          types: ['node'],
          typeRoots: [join(root, 'node_modules/@types')],
        },
        files: ['consumer.ts'],
      }),
    );
    const tsc = join(root, 'node_modules/typescript/bin/tsc');
    const r = spawnSync(node, [tsc, '-p', join(app, 'tsconfig.json')], { cwd: app, encoding: 'utf8' });
    expect(`${r.stdout}${r.stderr}`).toBe('');
    expect(r.status).toBe(0);
  });

  it('indexes, searches and (when Chromium is available) drives a browser from the installed package', () => {
    writeFileSync(
      join(app, 'smoke.mjs'),
      `import { BashirWeb } from 'bashirweb';
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: process.argv[2] }, logging: { level: 'error' } } }).initialize();
const out = {};
try {
  await bw.index.addHtml('<title>Pumped storage</title><main><h1>Pumped storage</h1><p>Hydro reservoirs store energy for the grid.</p></main>', 'https://e2e.example/pumped');
  const res = await bw.search('reservoirs', { mode: 'local' });
  out.search = res.results.map((r) => ({ title: r.title, source: r.source }));
  if (process.env.BW_E2E_BROWSER === '1') {
    const page = await bw.openPage();
    await page.setContent('<label>Email <input id="e"></label><button>Save</button>');
    await page.smart.fill('Email', 'e2e@example.com');
    out.filled = (await page.smart.find('Email')).value;
    out.screenshotBytes = (await page.screenshot()).buffer.length;
  }
} finally {
  await bw.shutdown();
}
console.log(JSON.stringify(out));
`,
    );
    const out = JSON.parse(
      run(['smoke.mjs', join(work, 'smoke-data')], app, { BW_E2E_BROWSER: hasBrowser ? '1' : '0' })
        .trim()
        .split('\n')
        .at(-1)!,
    ) as {
      search: Array<{ title: string; source: string }>;
      filled?: string;
      screenshotBytes?: number;
    };
    expect(out.search[0]).toEqual({ title: 'Pumped storage', source: 'index' });
    if (hasBrowser) {
      expect(out.filled).toBe('e2e@example.com');
      expect(out.screenshotBytes).toBeGreaterThan(1000);
    }
  });
});
