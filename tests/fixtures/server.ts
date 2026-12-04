/**
 * Local fixture HTTP server used by integration tests and examples. Serves tests/fixtures/site and a few dynamic
 * routes. Never contacts third-party sites.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('./site', import.meta.url)));
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.csv': 'text/csv; charset=utf-8',
};

export interface FixtureServer {
  url: string;
  port: number;
  server: Server;
  /** Request log (method + path) for assertions. */
  requests: Array<{ method: string; path: string; userAgent: string | undefined; at: number }>;
  close(): Promise<void>;
}

function readBody(req: IncomingMessage, limit = 5 * 1024 * 1024): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        fail(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', fail);
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** A tiny stand-in for a SearXNG instance's JSON API that returns results pointing at the fixture site. */
function searxng(origin: string, q: string): unknown {
  const all = [
    {
      url: `${origin}/articles/wind.html`,
      title: 'Wind Turbines and the Grid',
      content: 'How wind turbines generate electricity.',
      score: 2.5,
      engines: ['fixture-a'],
      words: ['wind', 'turbine', 'turbines', 'energy', 'electricity'],
    },
    {
      url: `${origin}/articles/solar.html`,
      title: 'How Solar Panels Convert Sunlight',
      content: 'Photovoltaic cells turn sunlight into electricity.',
      score: 2.0,
      engines: ['fixture-a', 'fixture-b'],
      words: ['solar', 'panels', 'photovoltaic', 'energy', 'electricity'],
    },
    {
      url: 'https://external.example/solar-guide',
      title: 'External solar guide',
      content: 'An external result that only the source knows about.',
      score: 1.0,
      engines: ['fixture-b'],
      publishedDate: '2023-11-02T00:00:00Z',
      words: ['solar', 'energy'],
    },
  ];
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const results = all.filter((r) => terms.some((t) => r.words.includes(t))).map(({ words: _w, ...r }) => r);
  return { query: q, number_of_results: results.length, results };
}

async function handle(req: IncomingMessage, res: ServerResponse, origin: string): Promise<void> {
  const url = new URL(req.url ?? '/', origin);
  const path = url.pathname;
  if (path === '/redirect') {
    const code = Number(url.searchParams.get('code') ?? 302);
    res.writeHead([301, 302, 303, 307, 308].includes(code) ? code : 302, { location: url.searchParams.get('to') ?? '/' }).end();
    return;
  }
  if (path === '/api/echo') {
    // JSON echo for API-client tests: method, path, query, selected headers and body.
    const body = (await readBody(req)).toString('utf8');
    const pick = ['authorization', 'cookie', 'content-type', 'x-test', 'user-agent'];
    const headers = Object.fromEntries(pick.filter((h) => req.headers[h] !== undefined).map((h) => [h, String(req.headers[h])]));
    const extra: Record<string, string> = { 'content-type': TYPES['.json']! };
    if (url.searchParams.get('setCookie')) extra['set-cookie'] = `fixture=${encodeURIComponent(url.searchParams.get('setCookie')!)}; Path=/`;
    res.writeHead(200, extra).end(JSON.stringify({ method: req.method, path, query: Object.fromEntries(url.searchParams), headers, body }));
    return;
  }
  if (path === '/auth/basic') {
    const expected = `Basic ${Buffer.from('ada:lovelace').toString('base64')}`;
    if (req.headers['authorization'] !== expected) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="fixture"', 'content-type': 'text/plain' }).end('unauthorized');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Auth</title><p>welcome ada</p>');
    return;
  }
  if (path === '/redirect-external') {
    res.writeHead(302, { location: url.searchParams.get('to') ?? 'http://169.254.169.254/latest/meta-data/' }).end();
    return;
  }
  if (path === '/slow') {
    const ms = Math.min(Number(url.searchParams.get('ms') ?? 1000), 30_000);
    await new Promise((r) => setTimeout(r, ms));
    res.writeHead(200, { 'content-type': TYPES['.html']! }).end(`<!doctype html><title>Slow page</title><main><h1>Slow page</h1><p>Delayed ${ms}ms</p></main>`);
    return;
  }
  if (path.startsWith('/status/')) {
    const code = Number(path.slice(8)) || 500;
    res.writeHead(code, { 'content-type': TYPES['.html']! }).end(`<!doctype html><title>Status ${code}</title><h1>Status ${code}</h1>`);
    return;
  }
  if (path === '/files/report.csv') {
    res
      .writeHead(200, { 'content-type': TYPES['.csv']!, 'content-disposition': 'attachment; filename="report.csv"' })
      .end('region,output_mwh\nnorth,120\nsouth,95\n');
    return;
  }
  if (path === '/searxng/search') {
    if (url.searchParams.get('format') !== 'json') {
      res.writeHead(403).end('json format disabled');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES['.json']! }).end(JSON.stringify(searxng(origin, url.searchParams.get('q') ?? '')));
    return;
  }
  if (path === '/echo' && req.method === 'POST') {
    const body = (await readBody(req)).toString('utf8');
    const ct = req.headers['content-type'] ?? '';
    const fields = ct.includes('application/x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(body)) : { raw: body.slice(0, 2000) };
    const rows = Object.entries(fields)
      .map(
        ([k, v]) =>
          `<tr><th>${escapeHtml(k)}</th><td data-field="${escapeHtml(k)}">${escapeHtml(k.toLowerCase().includes('password') ? '[received]' : String(v))}</td></tr>`,
      )
      .join('');
    res
      .writeHead(200, { 'content-type': TYPES['.html']! })
      .end(`<!doctype html><title>Submitted</title><main><h1>Form submitted</h1><table>${rows}</table></main>`);
    return;
  }
  if (path === '/upload' && req.method === 'POST') {
    const body = await readBody(req);
    const m = /filename="([^"]+)"/.exec(body.toString('latin1'));
    res
      .writeHead(200, { 'content-type': TYPES['.html']! })
      .end(
        `<!doctype html><title>Uploaded</title><main><h1>Upload received</h1><p id="filename">${escapeHtml(m?.[1] ?? 'none')}</p><p id="bytes">${body.length}</p></main>`,
      );
    return;
  }
  // Static files.
  let rel = decodeURIComponent(path);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(ROOT, rel));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const st = await stat(file);
    if (!st.isFile()) throw new Error('not a file');
    const ext = extname(file);
    let body: Buffer | string = await readFile(file);
    if (ext === '.txt' || ext === '.xml' || ext === '.html') body = body.toString('utf8').replaceAll('{{ORIGIN}}', origin);
    res.writeHead(200, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(404, { 'content-type': TYPES['.html']! }).end('<!doctype html><title>Not found</title><h1>Not found</h1>');
  }
}

/** Starts the fixture server on 127.0.0.1 with an ephemeral port (or the given port). */
export async function startFixtureServer(port = 0, host = '127.0.0.1'): Promise<FixtureServer> {
  const requests: FixtureServer['requests'] = [];
  let origin = '';
  const server = createServer((req, res) => {
    requests.push({ method: req.method ?? 'GET', path: req.url ?? '/', userAgent: req.headers['user-agent'], at: Date.now() });
    handle(req, res, origin).catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(error));
    });
  });
  await new Promise<void>((ok) => server.listen(port, host, ok));
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  origin = `http://${host}:${actualPort}`;
  return {
    url: origin,
    port: actualPort,
    server,
    requests,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  };
}

// Allow running directly: `npx tsx tests/fixtures/server.ts [port]`.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startFixtureServer(Number(process.argv[2] ?? 4173), process.argv[3] ?? '127.0.0.1');
  console.log(`Fixture server listening on ${s.url}`);
}
