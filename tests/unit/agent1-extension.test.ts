/**
 * Tests for the Agent 1 Chrome Extension bridge protocol.
 *
 * Tests the HTTP endpoints exposed by agent1-terminal.mjs and the
 * request/response protocol between Agent 1 and the Chrome extension.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';

// ── Mock extension protocol server ────────────────────────────────────────

interface PendingRequest {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  createdAt: number;
  type: string;
}

function createExtensionServer() {
  const AUTH_TOKEN = randomBytes(32).toString('hex');
  const TOKEN_HASH = createHash('sha256').update(AUTH_TOKEN).digest('hex');
  const pending = new Map<string, PendingRequest>();
  const inbox = new Map<string, { type: string; data: unknown }>();
  let extensionConnected = false;
  let lastSeen = 0;
  let req_origin: string | undefined = undefined;
  let serverPort = 0;

  function isAllowedOrigin(origin: string | undefined): boolean {
    if (!origin) return false;
    if (origin === 'http://localhost') return true;
    if (origin === `http://127.0.0.1:${serverPort}`) return true;
    if (origin.startsWith('chrome-extension://')) {
      const id = origin.slice('chrome-extension://'.length).split('/')[0];
      return !!id && /^[a-z0-9]{32}$/.test(id);
    }
    return false;
  }

  function authenticate(req: IncomingMessage): boolean {
    // Only Authorization: Bearer header — tokens are never accepted via
    // query parameters to avoid URL leakage.
    const header = req.headers['authorization'];
    if (header && header.startsWith('Bearer ')) {
      return createHash('sha256').update(header.slice(7).trim()).digest('hex') === TOKEN_HASH;
    }
    return false;
  }

  function sendJson(res: ServerResponse, status: number, body: unknown) {
    const payload = JSON.stringify(body);
    let allowOrigin = 'null';
    if (req_origin && isAllowedOrigin(req_origin)) allowOrigin = req_origin;
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end(payload);
  }

  function readBody(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (chunk) => (data += chunk));
      req.on('end', () => {
        try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); }
      });
      req.on('error', reject);
    });
  }

  const server = createServer(async (req, res) => {
    req_origin = req.headers['origin'] as string | undefined;

    if (req.method === 'OPTIONS') {
      const origin = req.headers['origin'];
      const allowedOrigin = isAllowedOrigin(origin) ? origin : null;
      const headers: Record<string, string> = {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Vary': 'Origin',
      };
      if (allowedOrigin) headers['Access-Control-Allow-Origin'] = allowedOrigin;
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const url = new URL(req.url!, 'http://localhost');

    // Ping — no auth required
    if (url.pathname === '/v1/extension/ping' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, agentUrl: 'http://localhost', authRequired: true, extensionConnected });
      return;
    }

    // All other endpoints require auth
    if (!authenticate(req)) {
      sendJson(res, 401, { error: 'Unauthorized: missing or invalid token' });
      return;
    }

    if (url.pathname === '/v1/extension/poll' && req.method === 'POST') {
      await readBody(req); // Body is discarded for poll
      extensionConnected = true;
      lastSeen = Date.now();

      const requests = [];
      for (const [requestId, reqData] of inbox) {
        requests.push({ requestId, ...reqData });
        inbox.delete(requestId);
      }
      sendJson(res, 200, { ok: true, extensionConnected: true, requests });
      return;
    }

    if (url.pathname === '/v1/extension/respond' && req.method === 'POST') {
      const body = await readBody(req) as Record<string, unknown>;
      extensionConnected = true;
      lastSeen = Date.now();

      if (body.requestId) {
        const pendingReq = pending.get(body.requestId as string);
        if (pendingReq) {
          clearTimeout(pendingReq.timer);
          pending.delete(body.requestId as string);
          if (body.error) pendingReq.reject(new Error(body.error as string));
          else pendingReq.resolve(body);
        }
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/v1/extension/event' && req.method === 'POST') {
      await readBody(req); // Body is discarded for event
      extensionConnected = true;
      lastSeen = Date.now();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/v1/status' && req.method === 'GET') {
      sendJson(res, 200, { extensionConnected, pending: pending.size, inboxSize: inbox.size });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return {
    server,
    AUTH_TOKEN,
    pending,
    inbox,
    getConnected: () => extensionConnected,
    getLastSeen: () => lastSeen,
    /** Simulates Agent 1 sending a request to the extension */
    sendRequest: (type: string, data: Record<string, unknown>, timeout = 5000) => {
      const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (pending.has(requestId)) {
            pending.delete(requestId);
            inbox.delete(requestId);
            reject(new Error(`Request ${requestId} timed out`));
          }
        }, timeout);
        pending.set(requestId, { resolve, reject, timer, createdAt: Date.now(), type });
        inbox.set(requestId, { type, data: { ...data, requestId, type } });
      });
    },
    /** Simulates the extension polling and responding */
    simulateExtensionPoll: async () => {
      const requests = [];
      for (const [requestId, reqData] of inbox) {
        requests.push({ requestId, ...reqData });
        inbox.delete(requestId);
      }
      return requests;
    },
    listen: (port: number) => new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', () => { serverPort = port; resolve(); }); }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Agent 1 Chrome Extension Bridge Protocol', () => {
  let ext: ReturnType<typeof createExtensionServer>;
  let port: number;
  let baseUrl: string;
  const authHeaders = () => ({ 'Authorization': `Bearer ${ext.AUTH_TOKEN}`, 'Content-Type': 'application/json' });

  beforeAll(async () => {
    ext = createExtensionServer();
    await ext.listen(0);
    port = (ext.server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await ext.close();
  });

  // ── Authentication tests ────────────────────────────────────────────────

  it('ping endpoint is accessible without authentication', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/ping`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.authRequired).toBe(true);
  });

  it('rejects poll endpoint without authentication', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.error).toContain('Unauthorized');
  });

  it('rejects respond endpoint with invalid token', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer wrong-token' },
      body: JSON.stringify({ requestId: 'x', ok: true }),
    });
    expect(res.status).toBe(401);
  });

  it('accepts poll endpoint with valid Bearer token', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/poll`, {
      method: 'POST',
      headers: authHeaders(),
      body: '{}',
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  it('rejects poll endpoint with query param token (no token in URLs)', async () => {
    // Tokens must not be accepted via query params to avoid URL leakage.
    const res = await fetch(`${baseUrl}/v1/extension/poll?token=${ext.AUTH_TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
  });

  // ── Request delivery tests ─────────────────────────────────────────────

  it('delivers requests via poll endpoint', async () => {
    // Start a request from Agent 1
    const promise = ext.sendRequest('submit_prompt', { text: 'Hello' }, 10_000);

    // Simulate extension polling
    const requests = await ext.simulateExtensionPoll();
    expect(requests.length).toBe(1);
    expect(requests[0]!.type).toBe('submit_prompt');
    expect((requests[0]!.data as { text: string }).text).toBe('Hello');

    // Extension responds
    await fetch(`${baseUrl}/v1/extension/respond`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ requestId: requests[0]!.requestId, ok: true, text: 'AI response' }),
    });

    // The pending promise should be resolved
    const result = await promise;
    expect(result).toMatchObject({ ok: true, text: 'AI response' });
  });

  it('matches responses to correct request IDs', async () => {
    const promise1 = ext.sendRequest('submit_prompt', { text: 'Prompt 1' }, 10_000);
    const promise2 = ext.sendRequest('submit_prompt', { text: 'Prompt 2' }, 10_000);

    const requests = await ext.simulateExtensionPoll();
    expect(requests.length).toBe(2);

    // Respond to both — each resolves the correct promise
    await fetch(`${baseUrl}/v1/extension/respond`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ requestId: requests[0]!.requestId, ok: true, text: 'Response for Prompt 1' }),
    });
    await fetch(`${baseUrl}/v1/extension/respond`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ requestId: requests[1]!.requestId, ok: true, text: 'Response for Prompt 2' }),
    });

    const [result1, result2] = await Promise.all([promise1, promise2]);
    const r1 = result1 as { text: string };
    const r2 = result2 as { text: string };
    expect(r1).toMatchObject({ text: 'Response for Prompt 1' });
    expect(r2).toMatchObject({ text: 'Response for Prompt 2' });
    expect(r1.text).not.toBe(r2.text);
  });

  it('handles multiple pending requests without mixing responses', async () => {
    const promises = [];
    for (let i = 0; i < 5; i++) {
      promises.push(ext.sendRequest('execute_action', { action: 'navigate', args: { url: `https://example.com/${i}` } }, 10_000));
    }

    const requests = await ext.simulateExtensionPoll();
    expect(requests.length).toBe(5);

    // Respond in reverse order to test ID matching
    for (let i = requests.length - 1; i >= 0; i--) {
      await fetch(`${baseUrl}/v1/extension/respond`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ requestId: requests[i]!.requestId, ok: true, result: { index: i } }),
      });
    }

    const results = await Promise.all(promises);
    const sorted = results.map((r) => (r as { result: { index: number } }).result.index).sort((a: number, b: number) => a - b);
    expect(sorted).toEqual([0, 1, 2, 3, 4]);
  });

  // ── Timeout and cleanup tests ────────────────────────────────────────────

  it('times out requests that are never responded to', async () => {
    const promise = ext.sendRequest('submit_prompt', { text: 'Will timeout' }, 500);
    await expect(promise).rejects.toThrow('timed out');
    // Request should be cleaned up from the inbox
    expect(ext.inbox.size).toBe(0);
  });

  it('rejects requests with error responses', async () => {
    const promise = ext.sendRequest('submit_prompt', { text: 'Will fail' }, 10_000);
    // Add a catch to prevent unhandled rejection
    promise.catch(() => {});
    const requests = await ext.simulateExtensionPoll();
    expect(requests.length).toBe(1);

    await fetch(`${baseUrl}/v1/extension/respond`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ requestId: requests[0]!.requestId, error: 'Element not found' }),
    });

    await expect(promise).rejects.toThrow('Element not found');
  });

  // ── Event tests ──────────────────────────────────────────────────────────

  it('accepts event endpoint with valid token', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/event`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ type: 'captcha_detected', tabId: '123' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  it('rejects event endpoint without token', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'captcha_detected', tabId: '123' }),
    });
    expect(res.status).toBe(401);
  });

  // ── Status and CORS tests ───────────────────────────────────────────────

  it('returns status with auth', async () => {
    const res = await fetch(`${baseUrl}/v1/status`, { headers: { 'Authorization': `Bearer ${ext.AUTH_TOKEN}` } });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty('extensionConnected');
  });

  it('handles CORS preflight', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/ping`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBeDefined();
  });

  it('accepts chrome-extension:// origin with valid 32-char ID in CORS preflight', async () => {
    // Real extension origins include the extension ID: chrome-extension://<32-char-id>/
    const extOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
    const res = await fetch(`${baseUrl}/v1/extension/ping`, {
      method: 'OPTIONS',
      headers: { 'Origin': extOrigin },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(extOrigin);
  });

  it('rejects chrome-extension:// origin with invalid ID in CORS preflight', async () => {
    // An origin with a non-32-char extension ID should not be echoed back
    const badOrigin = 'chrome-extension://tooshort';
    const res = await fetch(`${baseUrl}/v1/extension/ping`, {
      method: 'OPTIONS',
      headers: { 'Origin': badOrigin },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).not.toBe(badOrigin);
  });

  it('returns 404 for unknown endpoints', async () => {
    const res = await fetch(`${baseUrl}/v1/nonexistent`, { headers: authHeaders() });
    expect(res.status).toBe(404);
  });
});

describe('Agent 1 Chrome Extension manifest', () => {
  it('has a valid Manifest V3 manifest.json', async () => {
    const { readFileSync } = await import('node:fs');
    const manifest = JSON.parse(
      readFileSync(new URL('../../packages/chrome-extension/manifest.json', import.meta.url), 'utf-8'),
    );
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBeDefined();
    expect(manifest.version).toBeDefined();
    expect(manifest.background).toBeDefined();
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.content_scripts).toBeDefined();
    expect(manifest.content_scripts[0].js).toContain('content.js');
    expect(manifest.action).toBeDefined();
    expect(manifest.action.default_popup).toBe('popup.html');
    expect(manifest.permissions).toContain('tabs');
    expect(manifest.permissions).toContain('scripting');
    expect(manifest.permissions).toContain('storage');
    expect(manifest.optional_host_permissions).toContain('http://*/*');
    expect(manifest.optional_host_permissions).toContain('https://*/*');
  });

  it('has all required extension files', async () => {
    const { readFileSync } = await import('node:fs');
    const basePath = new URL('../../packages/chrome-extension/', import.meta.url);
    const files = ['manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.js', 'styles.css'];
    for (const file of files) {
      const content = readFileSync(new URL(file, basePath), 'utf-8');
      expect(content.length).toBeGreaterThan(0);
    }
  });

  it('background.js includes authentication handling', async () => {
    const { readFileSync } = await import('node:fs');
    const bg = readFileSync(new URL('../../packages/chrome-extension/background.js', import.meta.url), 'utf-8');
    expect(bg).toContain('authToken');
    expect(bg).toContain('getAuthHeaders');
    expect(bg).toContain('poll');
    expect(bg).toContain('getReasoningTabId');
    expect(bg).toContain('selectReasoningTab');
    expect(bg).not.toContain('await getFirstAiTabId()');
    // getAuthQuery must NOT exist — tokens are not passed in URLs
    expect(bg).not.toContain('getAuthQuery');
    expect(bg).not.toContain('?token=');
  });

  it('popup exposes AI-tab selection and optional website permissions', async () => {
    const { readFileSync } = await import('node:fs');
    const popup = readFileSync(new URL('../../packages/chrome-extension/popup.js', import.meta.url), 'utf-8');
    const html = readFileSync(new URL('../../packages/chrome-extension/popup.html', import.meta.url), 'utf-8');
    expect(popup).toContain('select_reasoning_tab');
    expect(popup).toContain('chrome.permissions.request');
    expect(html).toContain('grant-sites-btn');
    expect(html).toContain('reasoning-tab');
  });

  it('content.js includes CAPTCHA detection', async () => {
    const { readFileSync } = await import('node:fs');
    const content = readFileSync(new URL('../../packages/chrome-extension/content.js', import.meta.url), 'utf-8');
    expect(content).toContain('detectCaptcha');
    expect(content).toContain('CAPTCHA_PATTERNS');
    expect(content).toContain('check_captcha');
    expect(content).toContain('check_ready');
    expect(content).toContain('checkResponseProgress');
  });

  it('agent1-terminal.mjs includes authentication on all endpoints', async () => {
    const { readFileSync } = await import('node:fs');
    const term = readFileSync(new URL('../../packages/core/agent1-terminal.mjs', import.meta.url), 'utf-8');
    expect(term).toContain('AUTH_TOKEN');
    expect(term).toContain('authenticate');
    expect(term).toContain('TOKEN_HASH');
    expect(term).toContain('sendToExtension');
    expect(term).toContain('extensionInbox');
    expect(term).toContain('extension/poll');
    expect(term).toContain('extension/respond');
    expect(term).toContain('extension/event');
    expect(term).toContain('BashirWeb>');
    expect(term).toContain('copyTokenToClipboard');
    expect(term).toContain('createAuthToken');
  });
});
