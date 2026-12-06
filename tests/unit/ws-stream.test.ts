import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { JobQueue } from '@dream_engine/server';
import { JobProgressStream, WS_PATH } from '@dream_engine/server';

/** Starts a bare HTTP server with a JobProgressStream and returns connection info. */
async function startStream(tokens: string[] = []) {
  const httpServer = createServer();
  const queue = new JobQueue({ concurrency: 2, maxJobsPerOwner: 5 });
  const stream = new JobProgressStream(httpServer, { tokens }, queue);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address() as { port: number };
  const url = `ws://127.0.0.1:${addr.port}${WS_PATH}`;
  return { httpServer, stream, queue, url, close: () => stream.close().then(() => queue.close()) };
}

/** Opens a WebSocket client and collects decoded frames. */
function connect(url: string, protocols?: string[]) {
  const frames: Array<Record<string, unknown>> = [];
  const ws = new WebSocket(url, protocols);
  ws.on('message', (data) => {
    frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  const opened = new Promise<void>((resolve, reject) => {
    ws.on('open', () => resolve());
    ws.on('error', reject);
  });
  return { ws, frames, opened };
}

/** Waits until a predicate matches a frame already received, or times out. */
async function waitForFrame(frames: Array<Record<string, unknown>>, pred: (f: Record<string, unknown>) => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    if (frames.some(pred)) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out waiting for frame');
}

describe('JobQueue events', () => {
  it('emits lifecycle events on start, progress and completion', async () => {
    const q = new JobQueue({ concurrency: 1, maxJobsPerOwner: 2 });
    const events: string[] = [];
    const unsub = q.subscribe((e) => events.push(e.status));
    q.enqueue('o', 'work', async ({ progress }) => {
      progress({ step: 1 });
      progress({ step: 2 });
      return 'done';
    });
    await new Promise((r) => setTimeout(r, 50));
    await q.close();
    unsub();
    expect(events).toContain('running');
    expect(events).toContain('completed');
    // progress updates also re-emit while running, so running fires at least once;
    // the terminal state fires exactly once.
    expect(events.filter((e) => e === 'running').length).toBeGreaterThanOrEqual(1);
    expect(events.filter((e) => e === 'completed')).toHaveLength(1);
  });

  it('stops emitting after unsubscribe', async () => {
    const q = new JobQueue({ concurrency: 1, maxJobsPerOwner: 2 });
    let count = 0;
    const unsub = q.subscribe(() => count++);
    q.enqueue('o', 'work', async () => 'ok');
    await new Promise((r) => setTimeout(r, 30));
    unsub();
    const before = count;
    q.enqueue('o', 'work', async () => 'ok');
    await new Promise((r) => setTimeout(r, 30));
    await q.close();
    expect(count).toBe(before);
  });
});

describe('JobProgressStream', () => {
  it('sends a hello frame on connect', async () => {
    const { url, close } = await startStream();
    const { ws, frames, opened } = connect(url);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    expect(frames[0]).toMatchObject({ type: 'hello' });
    ws.close();
    await close();
  });

  it('rejects unauthenticated clients when tokens are configured', async () => {
    const { url, close } = await startStream(['secret-token']);
    const { ws, frames, opened } = connect(url);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    expect(frames[0]).toMatchObject({ type: 'error', error: { code: 'SECURITY' } });
    ws.close();
    await close();
  });

  it('accepts authenticated clients via Sec-WebSocket-Protocol', async () => {
    const { url, close } = await startStream(['secret-token']);
    const { ws, frames, opened } = connect(url, ['bearer.secret-token']);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    expect(frames[0]).toMatchObject({ type: 'hello' });
    ws.close();
    await close();
  });

  it('rejects tokens in the query string even when valid', async () => {
    const { url, close } = await startStream(['secret-token']);
    // A valid token in ?token= must NOT authenticate — tokens are only
    // accepted via the Sec-WebSocket-Protocol header.
    const { ws, frames, opened } = connect(`${url}?token=secret-token`);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    expect(frames[0]).toMatchObject({ type: 'error', error: { code: 'SECURITY' } });
    ws.close();
    await close();
  });

  it('streams job events to connected clients', async () => {
    const { url, queue, close } = await startStream();
    const { ws, frames, opened } = connect(url);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    const job = queue.enqueue('o', 'work', async ({ progress }) => {
      progress({ step: 1 });
      return 'result';
    });
    await new Promise((r) => setTimeout(r, 60));
    const events = frames.filter((f) => f.type === 'event') as Array<Record<string, unknown>>;
    const eventJobIds = events.map((e) => (e.event as { jobId: string }).jobId);
    expect(eventJobIds).toContain(job.id);
    const completed = events.find((e) => (e.event as { status: string }).status === 'completed');
    expect(completed).toBeDefined();
    expect((completed!.event as { result: unknown }).result).toBe('result');
    ws.close();
    await close();
  });

  it('filters events by jobId after subscribe', async () => {
    const { url, queue, close } = await startStream();
    const { ws, frames, opened } = connect(url);
    await opened;
    await waitForFrame(frames, (f) => f.type === 'hello');
    // Enqueue job `a` (long-running so it stays active past subscribe) and learn its id.
    const a = queue.enqueue('o', 'work', async ({ signal }) => {
      await new Promise((r) => setTimeout(r, 80));
      if (signal.aborted) throw new Error('aborted');
      return 'a';
    });
    // Subscribe to only job `a`, and wait for the server to confirm.
    ws.send(JSON.stringify({ type: 'subscribe', jobId: a.id }));
    await waitForFrame(frames, (f) => f.type === 'hello' && (f.info as { subscribed?: string }).subscribed === a.id);
    // Now enqueue job `b`; its events must be filtered out.
    const b = queue.enqueue('o', 'work', async () => 'b');
    await new Promise((r) => setTimeout(r, 120));
    const events = frames.filter((f) => f.type === 'event') as Array<Record<string, unknown>>;
    const ids = events.map((e) => (e.event as { jobId: string }).jobId);
    expect(ids).toContain(a.id);
    expect(ids).not.toContain(b.id);
    ws.close();
    await close();
  });

  it('isolates job events by owner when tokens are configured', async () => {
    const tokens = ['token-one', 'token-two'];
    const { url, queue, close } = await startStream(tokens);
    const { ws, frames, opened } = connect(url, [`bearer.${tokens[0]}`]);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    const otherJob = queue.enqueue('tok_other', 'work', async () => 'x');
    await new Promise((r) => setTimeout(r, 60));
    const events = frames.filter((f) => f.type === 'event') as Array<Record<string, unknown>>;
    const owners = events.map((e) => (e.event as { owner: string }).owner);
    expect(owners).not.toContain('tok_other');
    expect(otherJob).toBeDefined();
    ws.close();
    await close();
  });

  it('answers ping frames with pong', async () => {
    const { url, close } = await startStream();
    const { ws, frames, opened } = connect(url);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    ws.send(JSON.stringify({ type: 'ping' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(frames.some((f) => f.type === 'pong')).toBe(true);
    ws.close();
    await close();
  });

  it('reports invalid frames with a validation error', async () => {
    const { url, close } = await startStream();
    const { ws, frames, opened } = connect(url);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    ws.send('not json');
    await new Promise((r) => setTimeout(r, 20));
    expect(frames.some((f) => f.type === 'error' && (f.error as { code: string }).code === 'VALIDATION')).toBe(true);
    ws.close();
    await close();
  });

  it('tracks client count and closes cleanly', async () => {
    const ctx = await startStream();
    expect(ctx.stream.clientCount).toBe(0);
    const { ws, opened } = connect(ctx.url);
    await opened;
    await new Promise((r) => setTimeout(r, 20));
    expect(ctx.stream.clientCount).toBe(1);
    ws.close();
    await new Promise((r) => setTimeout(r, 30));
    expect(ctx.stream.clientCount).toBe(0);
    await ctx.close();
  });
});
