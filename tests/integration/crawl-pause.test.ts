import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFixtureServer, type FixtureServer } from '../fixtures/server.ts';
import { createTestBw } from '../helpers/bw.ts';

let fx: FixtureServer;
let env: Awaited<ReturnType<typeof createTestBw>>;

beforeAll(async () => {
  fx = await startFixtureServer();
  env = await createTestBw({ crawler: { perDomainDelay: 0 } });
});

afterAll(async () => {
  await env?.cleanup();
  await fx?.close();
});

describe('crawl pause/resume', () => {
  it('pauses at a page boundary and resumes to completion', async () => {
    let pauseOnce: (() => void) | null = null;
    const job = env.bw.startCrawl({
      seeds: [`${fx.url}/`],
      maxDepth: 1,
      maxPages: 20,
      onPage: () => {
        if (pauseOnce) {
          pauseOnce();
          pauseOnce = null;
        }
      },
    });

    // Pause after the first page is processed.
    await new Promise<void>((resolve) => {
      pauseOnce = () => {
        void job.pause();
        resolve();
      };
    });
    // Give the crawl a tick to register the paused status.
    await new Promise((r) => setTimeout(r, 50));
    expect(job.isPaused).toBe(true);
    expect(job.report.status).toBe('paused');

    const visitedWhenPaused = job.report.visited;
    // While paused, no new pages should be processed.
    await new Promise((r) => setTimeout(r, 150));
    expect(job.report.visited).toBe(visitedWhenPaused);

    // Resume and await completion.
    job.resume();
    expect(job.isPaused).toBe(false);
    const report = await job.done;
    expect(report.status).toBe('completed');
    expect(report.visited).toBeGreaterThan(visitedWhenPaused);
  }, 30_000);

  it('pause() is a no-op after the crawl has finished', async () => {
    const report = await env.bw.crawl({ seeds: [`${fx.url}/features.html`], maxDepth: 0, maxPages: 1 });
    expect(report.status).toBe('completed');
    const job = env.bw.startCrawl({ seeds: [`${fx.url}/features.html`], maxDepth: 0, maxPages: 1 });
    const done = await job.done;
    expect(done.status).toBe('completed');
    await expect(job.pause()).resolves.toBeUndefined();
    expect(job.report.status).toBe('completed');
  }, 30_000);

  it('cancel still works alongside pause state', async () => {
    const job = env.bw.startCrawl({ seeds: [`${fx.url}/`], maxDepth: 2, maxPages: 50, perDomainDelay: 5 });
    await job.pause();
    expect(job.report.status).toBe('paused');
    job.cancel();
    const report = await job.done;
    expect(report.status).toBe('cancelled');
  }, 30_000);
});

describe('crawl change detection and incremental crawling', () => {
  it('records fingerprints on the first crawl', async () => {
    const report = await env.bw.crawl({ seeds: [`${fx.url}/features.html`], maxDepth: 0, maxPages: 1 });
    expect(report.fetched).toBe(1);
    expect(report.unchanged).toBe(0);
  }, 30_000);

  it('skips unchanged pages on an incremental re-crawl', async () => {
    // First crawl establishes the fingerprint.
    const first = await env.bw.crawl({ seeds: [`${fx.url}/features.html`], maxDepth: 0, maxPages: 1 });
    expect(first.fetched).toBe(1);

    // Second crawl, incremental: the page is unchanged, so it is skipped.
    const second = await env.bw.crawl({ seeds: [`${fx.url}/features.html`], maxDepth: 0, maxPages: 1, incremental: true });
    expect(second.unchanged).toBe(1);
    expect(second.fetched).toBe(0);
    expect(second.pages[0]!.outcome).toBe('unchanged');
  }, 30_000);

  it('re-fetches a page when incremental is off (backward compatible)', async () => {
    const first = await env.bw.crawl({ seeds: [`${fx.url}/features.html`], maxDepth: 0, maxPages: 1 });
    expect(first.fetched).toBe(1);
    // Non-incremental re-crawl re-fetches normally; fingerprints are still recorded.
    const second = await env.bw.crawl({ seeds: [`${fx.url}/features.html`], maxDepth: 0, maxPages: 1 });
    expect(second.fetched).toBe(1);
    expect(second.unchanged).toBe(0);
  }, 30_000);
});
