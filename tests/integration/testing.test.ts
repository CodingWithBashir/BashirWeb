import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runTests } from '@dream_engine/testing';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';

let fx: FixtureServer;
let workspace: string;

beforeAll(async () => {
  fx = await startFixtureServer();
  workspace = mkdtempSync(join(tmpdir(), 'bw-testing-'));
});

afterAll(async () => {
  await fx?.close();
});

/** Writes a test file into the workspace and returns its absolute path. */
function writeTestFile(name: string, content: string): string {
  const path = join(workspace, name);
  writeFileSync(path, content);
  return path;
}

describe('test runner', () => {
  it('runs a passing test file and reports success', async () => {
    const file = writeTestFile(
      'pass.test.ts',
      `import { test, expect } from '@dream_engine/testing';

test('math works', () => {
  expect(1 + 1).toBe(2);
});

test('strings match', () => {
  expect('hello world').toContain('world');
});
`,
    );
    const summary = await runTests({
      configFile: false,
      config: { runtime: { dataDir: join(workspace, 'data') } },
      files: [file],
      overrides: { timeout: 15_000 },
    });
    expect(summary.total).toBe(2);
    expect(summary.passed).toBe(2);
    expect(summary.failed).toBe(0);
    expect(summary.exitCode).toBe(0);
  }, 30_000);

  it('reports failures with error details', async () => {
    const file = writeTestFile(
      'fail.test.ts',
      `import { test, expect } from '@dream_engine/testing';

test('fails on purpose', () => {
  expect(1).toBe(2);
});
`,
    );
    const summary = await runTests({
      configFile: false,
      config: { runtime: { dataDir: join(workspace, 'data') } },
      files: [file],
      overrides: { timeout: 15_000 },
    });
    expect(summary.total).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.exitCode).toBe(1);
    expect(summary.results[0]!.error?.message).toContain('expected 1 to be 2');
  }, 30_000);

  it('skips tests marked with test.skip', async () => {
    const file = writeTestFile(
      'skip.test.ts',
      `import { test, expect } from '@dream_engine/testing';

test('runs', () => {
  expect(true).toBe(true);
});

test.skip('skipped', () => {
  expect(true).toBe(false);
});
`,
    );
    const summary = await runTests({
      configFile: false,
      config: { runtime: { dataDir: join(workspace, 'data') } },
      files: [file],
      overrides: { timeout: 15_000 },
    });
    expect(summary.total).toBe(2);
    expect(summary.passed).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.exitCode).toBe(0);
  }, 30_000);

  it('runs browser tests against the fixture server with expect web matchers', async () => {
    const file = writeTestFile(
      'browser.test.ts',
      `import { test, expect } from '@dream_engine/testing';

test('page loads with expected title', async ({ page }) => {
  await page.goto('${fx.url}/');
  await expect(page).toHaveTitle(/Fixture Energy Library/);
});

test('locator assertions work', async ({ page }) => {
  await page.goto('${fx.url}/');
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.locator('h1')).toContainText('Fixture Energy Library');
});
`,
    );
    const summary = await runTests({
      configFile: false,
      config: { runtime: { dataDir: join(workspace, 'data') } },
      files: [file],
      overrides: { timeout: 20_000, expectTimeout: 8_000 },
    });
    expect(summary.total).toBe(2);
    expect(summary.passed).toBe(2);
    expect(summary.failed).toBe(0);
    expect(summary.exitCode).toBe(0);
  }, 60_000);

  it('filters by grep and tags', async () => {
    const file = writeTestFile(
      'filter.test.ts',
      `import { test, expect } from '@dream_engine/testing';

test('alpha', { tag: 'smoke' }, () => {
  expect(1).toBe(1);
});

test('beta', () => {
  expect(2).toBe(2);
});
`,
    );
    const byGrep = await runTests({
      configFile: false,
      config: { runtime: { dataDir: join(workspace, 'data') } },
      files: [file],
      grep: 'alpha',
      overrides: { timeout: 15_000 },
    });
    expect(byGrep.total).toBe(1);
    expect(byGrep.results[0]!.title).toContain('alpha');

    const byTag = await runTests({
      configFile: false,
      config: { runtime: { dataDir: join(workspace, 'data') } },
      files: [file],
      tags: ['smoke'],
      overrides: { timeout: 15_000 },
    });
    expect(byTag.total).toBe(1);
    expect(byTag.results[0]!.title).toContain('alpha');
  }, 30_000);

  it('reports test.step() timings', async () => {
    const file = writeTestFile(
      'steps.test.ts',
      `import { test, expect } from '@dream_engine/testing';

test('records steps', async ({}, info) => {
  await test.step('first step', async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
  await test.step('second step', async () => {
    expect(1).toBe(1);
  });
});
`,
    );
    const summary = await runTests({
      configFile: false,
      config: { runtime: { dataDir: join(workspace, 'data') } },
      files: [file],
      overrides: { timeout: 15_000 },
    });
    expect(summary.passed).toBe(1);
    expect(summary.results[0]!.steps).toHaveLength(2);
    expect(summary.results[0]!.steps[0]!.title).toBe('first step');
    expect(summary.results[0]!.steps[1]!.title).toBe('second step');
  }, 30_000);
});
