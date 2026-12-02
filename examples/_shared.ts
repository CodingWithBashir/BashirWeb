/**
 * Helpers shared by the examples.
 *
 * Every example runs fully offline against the small demo site bundled in this repository
 * (tests/fixtures/site), served on 127.0.0.1. Set EXAMPLE_URL to point an example at your own
 * site instead (some examples rely on the demo site's specific forms and pages).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFixtureServer } from '../tests/fixtures/server.ts';

export interface DemoSite {
  url: string;
  close(): Promise<void>;
}

export async function demoSite(): Promise<DemoSite> {
  if (process.env.EXAMPLE_URL) return { url: process.env.EXAMPLE_URL.replace(/\/$/, ''), close: async () => undefined };
  const fx = await startFixtureServer();
  return { url: fx.url, close: () => fx.close() };
}

/** A throwaway data directory so examples never touch your real ./.bashirweb. */
export function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'bashirweb-example-'));
}

export function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}
