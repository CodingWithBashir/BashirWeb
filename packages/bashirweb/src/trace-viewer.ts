/**
 * Offline Trace Viewer: serves a parsed Playwright trace over HTTP.
 *
 * `startTraceViewer(path)` parses the trace ZIP and serves:
 * - `/`           — the HTML viewer (timeline, screencast, logs)
 * - `/api/trace`  — the structured trace model (JSON)
 * - `/frames/<i>` — screencast JPEG frames
 *
 * Binds to 0.0.0.0 so it works in preview/container environments.
 */
import { createServer, type Server } from 'node:http';
import { readFrameImage, parseTrace, type TraceModel } from '@dream_engine/browser';

export interface TraceViewerOptions {
  /** Bind host (default 0.0.0.0). */
  host?: string;
  /** Bind port (default 0 = OS-assigned). */
  port?: number;
}

export interface TraceViewerHandle {
  /** The port the server is listening on. */
  port: number;
  /** The URL to open in a browser. */
  url: string;
  /** Stops the server. */
  close(): Promise<void>;
}

const VIEWER_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>BashirWeb Trace Viewer</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: #0f1115; color: #e6e6e6; }
  header { padding: 10px 16px; background: #161a21; border-bottom: 1px solid #2a2f3a; display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  header h1 { font-size: 14px; margin: 0; font-weight: 600; }
  .meta { color: #8a93a3; }
  main { display: grid; grid-template-columns: 320px 1fr 300px; height: calc(100vh - 49px); }
  .panel { overflow-y: auto; border-right: 1px solid #2a2f3a; }
  .actions { padding: 8px 0; }
  .action { padding: 6px 12px; cursor: pointer; border-left: 3px solid transparent; }
  .action:hover { background: #1a1f28; }
  .action.active { background: #1c2330; border-left-color: #4f8cff; }
  .action .method { color: #e6e6e6; }
  .action .cls { color: #6b7280; }
  .action .dur { float: right; color: #6b7280; }
  .action .params { color: #8a93a3; font-size: 11px; margin-top: 2px; white-space: pre-wrap; word-break: break-all; }
  .stage { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 16px; gap: 12px; }
  .stage img { max-width: 100%; max-height: 60vh; border: 1px solid #2a2f3a; background: #fff; }
  .scrubber { width: 100%; max-width: 720px; display: flex; align-items: center; gap: 8px; }
  .scrubber input { flex: 1; }
  .controls { display: flex; gap: 8px; }
  button { background: #1f2630; color: #e6e6e6; border: 1px solid #3a4150; border-radius: 4px; padding: 4px 10px; cursor: pointer; font: inherit; }
  button:hover { background: #2a3340; }
  .logs { padding: 8px 12px; }
  .log { padding: 2px 0; border-bottom: 1px solid #1a1f28; color: #b0b8c4; white-space: pre-wrap; word-break: break-all; }
  .empty { color: #6b7280; padding: 16px; }
  .net { padding: 8px 12px; }
  .net-row { padding: 2px 0; border-bottom: 1px solid #1a1f28; color: #b0b8c4; }
  .net-status { color: #4f8cff; }
</style>
</head>
<body>
<header>
  <h1>BashirWeb Trace Viewer</h1>
  <span class="meta" id="meta"></span>
</header>
<main>
  <div class="panel actions" id="actions"></div>
  <div class="panel stage">
    <div class="controls">
      <button id="play">▶ Play</button>
      <button id="prev">⏮ Prev</button>
      <button id="next">Next ⏭</button>
    </div>
    <img id="frame" alt="trace frame" />
    <div class="scrubber">
      <span id="time" class="meta"></span>
      <input id="range" type="range" min="0" max="0" value="0" />
      <span id="count" class="meta"></span>
    </div>
  </div>
  <div class="panel">
    <div class="logs" id="logs"></div>
    <div class="net" id="net"></div>
  </div>
</main>
<script>
let trace = null;
let frameIdx = 0;
let playing = false;
let playTimer = null;

async function load() {
  const res = await fetch('/api/trace');
  trace = await res.json();
  document.getElementById('meta').textContent =
    trace.browserName + ' · playwright ' + trace.playwrightVersion +
    ' · ' + trace.actions.length + ' actions · ' + trace.frames.length + ' frames · ' +
    (trace.duration / 1000).toFixed(1) + 's';
  renderActions();
  renderLogs();
  renderNet();
  setupScrubber();
  showFrame(0);
}

function renderActions() {
  const el = document.getElementById('actions');
  el.innerHTML = '';
  if (!trace.actions.length) { el.innerHTML = '<div class="empty">No actions</div>'; return; }
  for (const a of trace.actions) {
    const d = document.createElement('div');
    d.className = 'action';
    d.dataset.idx = a.index;
    d.innerHTML = '<span class="dur">' + a.duration.toFixed(0) + 'ms</span>' +
      '<span class="cls">' + esc(a.class) + '</span>.<span class="method">' + esc(a.method) + '</span>' +
      '<div class="params">' + esc(JSON.stringify(a.params)) + '</div>';
    d.onclick = () => { selectAction(a.index); };
    el.appendChild(d);
  }
}

function selectAction(idx) {
  document.querySelectorAll('.action').forEach(e => e.classList.toggle('active', +e.dataset.idx === idx));
  const a = trace.actions[idx];
  // Jump to the nearest frame at or before the action's start.
  const target = trace.frames.filter(f => f.timestamp <= a.startTime).pop();
  if (target) showFrame(target.index);
}

function renderLogs() {
  const el = document.getElementById('logs');
  el.innerHTML = '<div class="meta" style="padding:4px 0">Logs</div>';
  if (!trace.logs.length) { el.innerHTML += '<div class="empty">No logs</div>'; return; }
  for (const l of trace.logs) {
    const d = document.createElement('div');
    d.className = 'log';
    d.textContent = (l.time / 1000).toFixed(2) + 's  ' + l.message;
    el.appendChild(d);
  }
}

function renderNet() {
  const el = document.getElementById('net');
  el.innerHTML = '<div class="meta" style="padding:4px 0">Network</div>';
  if (!trace.network.length) { el.innerHTML += '<div class="empty">No network events</div>'; return; }
  for (const n of trace.network) {
    const d = document.createElement('div');
    d.className = 'net-row';
    const status = n.status !== undefined ? '<span class="net-status">' + n.status + '</span> ' : '';
    d.textContent = (n.time / 1000).toFixed(2) + 's  ' + status + (n.method || '') + ' ' + (n.url || '');
    el.appendChild(d);
  }
}

function setupScrubber() {
  const range = document.getElementById('range');
  range.max = String(Math.max(0, trace.frames.length - 1));
  document.getElementById('count').textContent = trace.frames.length + ' frames';
  range.oninput = () => { showFrame(+range.value); };
}

function showFrame(idx) {
  if (!trace.frames.length) { document.getElementById('frame').removeAttribute('src'); return; }
  frameIdx = Math.max(0, Math.min(idx, trace.frames.length - 1));
  const f = trace.frames[frameIdx];
  document.getElementById('frame').src = '/frames/' + f.index;
  document.getElementById('range').value = String(frameIdx);
  document.getElementById('time').textContent = (f.timestamp / 1000).toFixed(2) + 's';
}

function play() {
  playing = !playing;
  document.getElementById('play').textContent = playing ? '⏸ Pause' : '▶ Play';
  if (playing) {
    playTimer = setInterval(() => {
      if (frameIdx >= trace.frames.length - 1) { play(); return; }
      showFrame(frameIdx + 1);
    }, Math.max(50, trace.duration / trace.frames.length));
  } else if (playTimer) { clearInterval(playTimer); playTimer = null; }
}

function esc(s) { const d = document.createElement('div'); d.textContent = String(s); return d.innerHTML; }

document.getElementById('play').onclick = play;
document.getElementById('prev').onclick = () => showFrame(frameIdx - 1);
document.getElementById('next').onclick = () => showFrame(frameIdx + 1);
load();
</script>
</body>
</html>
`;

/** Starts the trace viewer HTTP server for a trace ZIP file. */
export async function startTraceViewer(tracePath: string, options: TraceViewerOptions = {}): Promise<TraceViewerHandle> {
  const model: TraceModel = parseTrace(tracePath);
  const host = options.host ?? '0.0.0.0';
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(VIEWER_HTML);
      return;
    }
    if (url.pathname === '/api/trace') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(model));
      return;
    }
    if (url.pathname.startsWith('/frames/')) {
      const index = Number(url.pathname.slice('/frames/'.length));
      const frame = model.frames.find((f) => f.index === index);
      if (!frame) {
        res.writeHead(404);
        res.end('frame not found');
        return;
      }
      try {
        const image = readFrameImage(tracePath, frame.file);
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
        res.end(image);
      } catch (error) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(String((error as Error).message));
      }
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });

  const port = await new Promise<number>((resolvePort, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => {
      const addr = server.address();
      resolvePort(typeof addr === 'object' && addr ? addr.port : (options.port ?? 0));
    });
  });

  return {
    port,
    url: `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
