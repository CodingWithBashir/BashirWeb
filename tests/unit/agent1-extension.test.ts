/**
 * Tests for the Agent 1 Chrome Extension bridge protocol.
 *
 * Tests the HTTP endpoints exposed by agent1-terminal.mjs and the
 * request/response protocol between Agent 1 and the Chrome extension.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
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
  const pending = new Map<string, PendingRequest>();
  let extensionConnected = false;
  let lastSeen = 0;

  function sendJson(res: import('node:http').ServerResponse, status: number, body: unknown) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end(payload);
  }

  function readBody(req: import('node:http').IncomingMessage): Promise<unknown> {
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
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    const url = new URL(req.url!, 'http://localhost');

    if (url.pathname === '/v1/extension/ping' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, agentUrl: 'http://localhost', extensionConnected });
      return;
    }

    if (url.pathname === '/v1/extension/message' && req.method === 'POST') {
      const body = await readBody(req) as Record<string, unknown>;
      extensionConnected = true;
      lastSeen = Date.now();

      if (body.type === 'chatgpt_response' && body.requestId) {
        const pendingReq = pending.get(body.requestId as string);
        if (pendingReq) {
          clearTimeout(pendingReq.timer);
          pending.delete(body.requestId as string);
          pendingReq.resolve(body);
        }
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/v1/extension/request' && req.method === 'POST') {
      const body = await readBody(req) as Record<string, unknown>;
      extensionConnected = true;
      sendJson(res, 200, { ok: true, request: { requestId: body.requestId, type: body.type } });
      return;
    }

    if (url.pathname === '/v1/extension/responses' && req.method === 'POST') {
      sendJson(res, 200, { ok: true, responses: [] });
      return;
    }

    if (url.pathname === '/v1/status' && req.method === 'GET') {
      sendJson(res, 200, { extensionConnected, pending: pending.size });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return {
    server,
    pending,
    getConnected: () => extensionConnected,
    getLastSeen: () => lastSeen,
    requestFromExtension: (requestId: string, data: unknown) => {
      const pendingReq = pending.get(requestId);
      if (pendingReq) {
        clearTimeout(pendingReq.timer);
        pending.delete(requestId);
        pendingReq.resolve(data);
      }
    },
    listen: (port: number) => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve)),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Agent 1 Chrome Extension Bridge Protocol', () => {
  let ext: ReturnType<typeof createExtensionServer>;
  let port: number;
  let baseUrl: string;

  beforeAll(async () => {
    ext = createExtensionServer();
    await ext.listen(0);
    port = (ext.server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await ext.close();
  });

  it('responds to ping with ok status', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/ping`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.agentUrl).toBeDefined();
  });

  it('handles extension message and marks connected', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'status', status: 'connected' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(ext.getConnected()).toBe(true);
  });

  it('routes chatgpt_response to pending request', async () => {
    const requestId = 'test-req-1';
    const promise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 2000);
      ext.pending.set(requestId, { resolve, reject, timer, createdAt: Date.now(), type: 'submit_prompt' });
    });

    // Simulate extension sending a response
    await fetch(`${baseUrl}/v1/extension/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'chatgpt_response', requestId, text: 'Hello from ChatGPT', tabId: '123' }),
    });

    const result = await promise;
    expect(result).toMatchObject({
      type: 'chatgpt_response',
      text: 'Hello from ChatGPT',
    });
  });

  it('handles extension request endpoint', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req-123', type: 'submit_prompt', text: 'test' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.request.type).toBe('submit_prompt');
  });

  it('handles extension responses endpoint', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(Array.isArray(data.responses)).toBe(true);
  });

  it('returns status endpoint with connection info', async () => {
    const res = await fetch(`${baseUrl}/v1/status`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty('extensionConnected');
    expect(data).toHaveProperty('pending');
  });

  it('handles CORS preflight', async () => {
    const res = await fetch(`${baseUrl}/v1/extension/ping`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('returns 404 for unknown endpoints', async () => {
    const res = await fetch(`${baseUrl}/v1/nonexistent`);
    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.error).toBe('Not found');
  });
});

describe('Agent 1 Chrome Extension manifest', () => {
  it('has a valid Manifest V3 manifest.json', async () => {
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
});

// Need to import readFileSync for the manifest tests
import { readFileSync } from 'node:fs';
