import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../../packages/bashirweb/dist/cli/main.js', import.meta.url));
let fx: FixtureServer;
let cwd: string;

beforeAll(async () => {
  fx = await startFixtureServer();
  cwd = mkdtempSync(join(tmpdir(), 'bw-cli-'));
});

afterAll(async () => {
  await fx?.close();
  rmSync(cwd, { recursive: true, force: true });
});

const cli = (...args: string[]) => run(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, BASHIRWEB_LOG_LEVEL: 'silent' } });

describe.skipIf(!existsSync(CLI))('CLI (requires `pnpm build`)', () => {
  it('prints version and help', async () => {
    expect((await cli('version')).stdout.trim()).toBe('0.1.0');
    expect((await cli('--help')).stdout).toContain('Usage: bashirweb');
  });

  it('initializes a project, crawls and searches', async () => {
    await cli('init');
    expect(existsSync(join(cwd, 'bashirweb.config.json'))).toBe(true);
    const crawl = JSON.parse((await cli('crawl', `${fx.url}/`, '--delay', '0', '--json')).stdout);
    expect(crawl.status).toBe('completed');
    const search = JSON.parse((await cli('search', 'photovoltaic', '--mode', 'local', '--json')).stdout);
    expect(search.results[0].title).toBe('How Solar Panels Convert Sunlight');
    const cfg = JSON.parse((await cli('config')).stdout);
    expect(cfg.crawler.maxDepth).toBe(2);
  });

  it('lists, summarizes, prunes and deletes artifacts', async () => {
    const dataDir = JSON.parse((await cli('config')).stdout).runtime.dataDir as string;
    const base = resolve(cwd, dataDir);
    mkdirSync(join(base, 'artifacts', 'traces'), { recursive: true });
    writeFileSync(join(base, 'artifacts', 'traces', 'run.zip'), 'trace');
    const list = JSON.parse((await cli('artifacts', 'list', 'traces', '--json')).stdout) as Array<{ id: string; bytes: number }>;
    expect(list).toEqual([expect.objectContaining({ id: 'traces/run.zip', bytes: 5 })]);
    expect((await cli('artifacts', 'stats')).stdout).toMatch(/traces\s+1 files, 5 bytes/);
    // No limits configured: prune keeps everything.
    expect(JSON.parse((await cli('artifacts', 'prune', '--json')).stdout).deleted).toEqual([]);
    expect((await cli('artifacts', 'delete', 'traces/run.zip')).stdout).toContain('Deleted.');
    await expect(cli('artifacts', 'delete', 'traces/run.zip')).rejects.toMatchObject({ code: 1 });
    await expect(cli('artifacts', 'delete', 'traces/../../../etc/passwd')).rejects.toMatchObject({ code: 1 });
    expect(existsSync(join(base, 'artifacts', 'traces', 'run.zip'))).toBe(false);
  });

  it('reports errors with a non-zero exit code', async () => {
    await expect(cli('frobnicate')).rejects.toMatchObject({ code: 1 });
  });
});
