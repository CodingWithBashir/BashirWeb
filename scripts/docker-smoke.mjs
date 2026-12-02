#!/usr/bin/env node
/* global fetch */
// End-to-end smoke test for a running BashirWeb server (used by CI against the Docker image).
//
//   BW_URL=http://127.0.0.1:7070 BW_TOKEN=... FIXTURES_URL=http://fixtures node scripts/docker-smoke.mjs
//
// FIXTURES_URL is the fixture site (tests/fixtures/site) as seen from the server; its host must be in
// BASHIRWEB_ALLOWED_HOSTS because the hosted network policy blocks private addresses.
// EXPECT_BACKEND (default sqlite-fts5) is the expected search index backend.

const base = (process.env.BW_URL ?? 'http://127.0.0.1:7070').replace(/\/$/, '');
const token = process.env.BW_TOKEN ?? '';
const fixtures = (process.env.FIXTURES_URL ?? '').replace(/\/$/, '');
const expectBackend = process.env.EXPECT_BACKEND ?? 'sqlite-fts5';
if (!token || !fixtures) {
  console.error('Set BW_TOKEN and FIXTURES_URL');
  process.exit(2);
}

let step = 0;
function check(cond, message, extra) {
  step++;
  if (!cond) {
    console.error(`FAIL ${step}. ${message}`);
    if (extra !== undefined) console.error(JSON.stringify(extra, null, 2).slice(0, 4000));
    // Surface the failure as an annotation, which is readable without downloading job logs.
    if (process.env.GITHUB_ACTIONS) {
      const detail = extra === undefined ? '' : ` ${JSON.stringify(extra).slice(0, 1500)}`;
      console.log(`::error title=docker-smoke (${base})::${`FAIL ${step}. ${message}${detail}`.replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`);
    }
    process.exit(1);
  }
  console.log(`ok   ${step}. ${message}`);
}

async function call(method, path, body, { auth = true } = {}) {
  const headers = { accept: 'application/json' };
  if (auth) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}

// 1. Wait for the server (image start includes Chromium checks).
const deadline = Date.now() + 120_000;
for (;;) {
  try {
    if ((await fetch(`${base}/health`)).ok) break;
  } catch {
    /* not up yet */
  }
  if (Date.now() > deadline) check(false, 'server became healthy within 120 s');
  await new Promise((r) => setTimeout(r, 1000));
}

const pub = await call('GET', '/health', undefined, { auth: false });
check(pub.status === 200 && pub.json.status === 'ok' && pub.json.checks === undefined, 'public /health is ok and hides internals', pub.json);
const health = await call('GET', '/health');
check(health.json.checks?.index?.backend === expectBackend, `index backend is ${expectBackend}`, health.json.checks?.index);
check(
  health.json.checks?.engines?.some((e) => e.engine === 'chromium' && e.source !== 'missing'),
  'Chromium is installed in the image',
  health.json.checks?.engines,
);
check((await call('GET', '/v1/info', undefined, { auth: false })).status === 401, 'API requires the token');

const dash = await call('GET', '/', undefined, { auth: false });
check(dash.status === 200 && dash.text.includes('<title>BashirWeb dashboard</title>'), 'dashboard is served at /');
check((dash.headers.get('content-security-policy') ?? '').includes("default-src 'self'"), 'dashboard has a strict CSP');

// 2. Crawl the fixture site through the job queue.
const crawl = await call('POST', '/v1/crawl', { seeds: [`${fixtures}/`], maxPages: 10, maxDepth: 2 });
check(crawl.status === 202 && crawl.json.id, 'crawl job accepted', crawl.json);
let job = crawl.json;
for (let i = 0; i < 12 && (job.status === 'queued' || job.status === 'running'); i++) job = (await call('GET', `/v1/jobs/${job.id}?wait=10000`)).json;
check(job.status === 'completed' && job.result.fetched >= 5, `crawl completed (${job.result?.fetched} fetched)`, job);
check(
  job.result.pages.some((p) => p.url.endsWith('/private/secret.html') && p.outcome === 'skipped'),
  'robots.txt Disallow was respected',
  job.result.pages,
);

// 3. Search the index that the crawl filled.
const search = await call('POST', '/v1/search', { query: 'turbines', mode: 'local' });
check(search.json.results?.[0]?.source === 'index' && /Wind Turbines/.test(search.json.results[0].title), 'local search finds crawled pages', search.json);
const stats = await call('GET', '/v1/index/stats');
check(stats.json.documents >= 5 && stats.json.backend === expectBackend, `index stats: ${stats.json.documents} documents`, stats.json);

// 4. Drive a real browser session in the container.
const session = await call('POST', '/v1/sessions', { name: 'smoke' });
check(session.status === 201 && session.json.id, 'session created', session.json);
const sid = session.json.id;
const page = await call('POST', `/v1/sessions/${sid}/pages`, { url: `${fixtures}/forms.html` });
check(page.status === 201 && page.json.navigation?.status === 200, 'page opened the fixture form', page.json);
const pid = page.json.pageId;
const act = (action, args) => call('POST', `/v1/sessions/${sid}/pages/${pid}/actions`, { action, args });
const fill = await act('smart.fill', { target: 'Email address', value: 'smoke@example.com' });
check(fill.status === 200, 'smart.fill by label', fill.json);
const shot = await act('screenshot', {});
check(shot.status === 200 && Buffer.from(shot.json.result.data, 'base64').subarray(1, 4).toString() === 'PNG', 'screenshot is a real PNG', {
  status: shot.status,
});
check((await call('DELETE', `/v1/sessions/${sid}`)).status === 200, 'session closed');

// 5. SSRF protection in the hosted policy.
const meta = await call('POST', '/v1/extract', { url: 'http://169.254.169.254/latest/meta-data/' });
check(meta.status === 403 && meta.json.error.code === 'SECURITY', 'cloud metadata endpoint is blocked', meta.json);
const local = await call('POST', '/v1/extract', { url: 'http://127.0.0.1:7070/health' });
check(local.status === 403, 'loopback is blocked for callers', local.json);

console.log(`\nDocker smoke test passed (${step} checks).`);
