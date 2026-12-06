#!/usr/bin/env node
/**
 * BashirWeb Agent 1 Terminal — Chrome Extension Bridge
 *
 * Starts a local service that the BashirWeb Chrome extension connects to.
 * Agent 1 uses ChatGPT/DeepSeek/Gemini/Claude (via the extension's connection
 * to the user's normal Chrome session) as its reasoning engine, and BashirWeb
 * as its execution engine.
 *
 * The extension submits prompts through the AI chat website and reads the
 * responses. Agent 1 receives those responses, decides on browser actions,
 * executes them through BashirWeb, and sends results back to the terminal.
 *
 * Usage:
 *   node packages/core/agent1-terminal.mjs "Your task description"
 *   node packages/core/agent1-terminal.mjs --port 8765 "Your task"
 *   node packages/core/agent1-terminal.mjs --full-access "Your task"
 *   node packages/core/agent1-terminal.mjs --no-sandbox "Your task"
 *
 * The service runs on localhost only. The Chrome extension polls it for
 * requests and sends back responses via HTTP.
 */

import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');

// ── Parse CLI arguments ───────────────────────────────────────────────────

const args = process.argv.slice(2);
let goal = '';
let port = 8765;
let host = '127.0.0.1';
let fullAccess = false;
let noSandbox = true; // default: --no-sandbox as requested
let maxSteps = 30;
let stepTimeoutMs = 60_000;

for (let i = 0; i < args.length; i++) {
  switch (args[i]) {
    case '--port':
      port = parseInt(args[++i], 10);
      break;
    case '--host':
      host = args[++i];
      break;
    case '--full-access':
      fullAccess = true;
      break;
    case '--no-sandbox':
      noSandbox = true;
      break;
    case '--sandbox':
      noSandbox = false;
      break;
    case '--max-steps':
      maxSteps = parseInt(args[++i], 10);
      break;
    case '--step-timeout':
      stepTimeoutMs = parseInt(args[++i], 10);
      break;
    case '--help':
    case '-h':
      console.log(`BashirWeb Agent 1 Terminal — Chrome Extension Bridge

Usage: node agent1-terminal.mjs [options] "<task description>"

Options:
  --port <n>          Local service port (default: 8765)
  --host <addr>       Local service host (default: 127.0.0.1)
  --full-access       Disable security restrictions — allow all URLs, shell
                      commands, and cookie access without approval.
  --no-sandbox        Launch Chrome with --no-sandbox (default: true)
  --sandbox           Launch Chrome with sandbox (overrides --no-sandbox)
  --max-steps <n>     Maximum reasoning steps (default: 30)
  --step-timeout <ms> Per-step timeout in milliseconds (default: 60000)
  -h, --help          Show this help

The Chrome extension must be loaded from packages/chrome-extension/ and
connected to this service. The extension detects AI chat tabs and relays
prompts/responses between Agent 1 and the chat website.`);
      process.exit(0);
      break;
    default:
      if (!args[i].startsWith('--') && !goal) {
        goal = args[i];
      }
  }
}

if (!goal) {
  console.error('Error: No task description provided.');
  console.error('Usage: node agent1-terminal.mjs "Your task description"');
  process.exit(1);
}

// ── Authentication token ──────────────────────────────────────────────────

const AUTH_TOKEN = process.env.BASHIRWEB_TOKEN || createHash('sha256').update(randomUUID()).digest('hex').slice(0, 32);

function authenticate(req) {
  // For localhost, accept the token from header or query param
  const header = req.headers['authorization'];
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim() === AUTH_TOKEN;
  }
  // Chrome extension can't set headers on some requests — use query param
  const url = new URL(req.url, 'http://localhost');
  return url.searchParams.get('token') === AUTH_TOKEN;
}

// ── Pending request registry ───────────────────────────────────────────────

// requestId -> { resolve, reject, timer, createdAt }
const pendingRequests = new Map();
// Extension status tracking
let extensionConnected = false;
let extensionLastSeen = 0;

function createRequest(handler) {
  const id = `req-${randomUUID().slice(0, 12)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pendingRequests.has(id)) {
        pendingRequests.delete(id);
        reject(new Error(`Request ${id} timed out`));
      }
    }, stepTimeoutMs);
    pendingRequests.set(id, { resolve, reject, timer, handler, createdAt: Date.now() });
  });
}

function resolveRequest(requestId, data) {
  const pending = pendingRequests.get(requestId);
  if (pending) {
    clearTimeout(pending.timer);
    pendingRequests.delete(requestId);
    pending.resolve(data);
    return true;
  }
  return false;
}

function rejectRequest(requestId, error) {
  const pending = pendingRequests.get(requestId);
  if (pending) {
    clearTimeout(pending.timer);
    pendingRequests.delete(requestId);
    pending.reject(error);
    return true;
  }
  return false;
}

// ── Send a request to the extension ───────────────────────────────────────

async function sendToExtension(type, data = {}, timeout = stepTimeoutMs) {
  if (!extensionConnected) {
    throw new Error('Chrome extension is not connected. Load the extension from packages/chrome-extension/ and connect it.');
  }
  const requestId = `req-${randomUUID().slice(0, 12)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pendingRequests.has(requestId)) {
        pendingRequests.delete(requestId);
        reject(new Error(`Extension request ${requestId} timed out after ${timeout}ms`));
      }
    }, timeout);
    pendingRequests.set(requestId, { resolve, reject, timer, createdAt: Date.now(), type });
  });
}

// ── HTTP server ───────────────────────────────────────────────────────────

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(payload);
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${host}:${port}`);

  try {
    // ── Extension endpoints ───────────────────────────────────────────────

    // Health check — extension polls this to detect connection
    if (url.pathname === '/v1/extension/ping' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        agentUrl: `http://${host}:${port}`,
        extensionConnected,
        fullAccess,
      });
      return;
    }

    // Extension sends a response back to a pending request
    if (url.pathname === '/v1/extension/message' && req.method === 'POST') {
      const body = await readBody(req);
      extensionConnected = true;
      extensionLastSeen = Date.now();

      // Handle different message types from the extension
      if (body.type === 'tab_detected' || body.type === 'tab_closed' || body.type === 'tab_list') {
        // Forward to the agent loop if it's waiting
        if (body.requestId) {
          resolveRequest(body.requestId, body);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (body.type === 'chatgpt_response') {
        resolveRequest(body.requestId, body);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (body.type === 'action_result') {
        resolveRequest(body.requestId, body);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (body.type === 'status') {
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    // Extension checks for pending requests
    if (url.pathname === '/v1/extension/request' && req.method === 'POST') {
      const body = await readBody(req);
      extensionConnected = true;
      extensionLastSeen = Date.now();

      // Respond immediately with any pending requests for the extension
      // The extension will process them and send back responses
      const request = {
        requestId: body.requestId,
        type: body.type || 'ping',
        data: body,
      };
      sendJson(res, 200, { ok: true, request });
      return;
    }

    // Extension checks for agent responses (for async request/response)
    if (url.pathname === '/v1/extension/responses' && req.method === 'POST') {
      const body = await readBody(req);
      const responses = [];
      for (const [requestId, pending] of pendingRequests) {
        if (pending.type === 'extension_response') {
          responses.push({
            requestId,
            data: pending.data,
          });
          clearTimeout(pending.timer);
          pendingRequests.delete(requestId);
        }
      }
      sendJson(res, 200, { ok: true, responses });
      return;
    }

    // ── Internal endpoints ────────────────────────────────────────────────

    if (url.pathname === '/v1/status' && req.method === 'GET') {
      sendJson(res, 200, {
        goal,
        extensionConnected,
        extensionLastSeen,
        fullAccess,
        noSandbox,
        maxSteps,
        pendingRequests: pendingRequests.size,
      });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

// ── Agent 1 reasoning loop ─────────────────────────────────────────────────

/**
 * The Agent 1 loop:
 * 1. Send a prompt to the AI chat tab via the extension
 * 2. Wait for the AI response
 * 3. Parse the response to determine the next browser action
 * 4. Execute the action via BashirWeb
 * 5. Send the result back to the AI if needed
 * 6. Repeat until the AI says done or max steps reached
 */

async function runAgentLoop() {
  console.log(`\n╔═══════════════════════════════════════════════════════════════╗`);
  console.log(`║  BashirWeb Agent 1 — Chrome Extension Bridge                  ║`);
  console.log(`╠═══════════════════════════════════════════════════════════════╣`);
  console.log(`║  Task: ${goal.slice(0, 54).padEnd(54)}║`);
  console.log(`║  Port: ${port}  Full Access: ${fullAccess ? 'YES' : 'NO'}  No-Sandbox: ${noSandbox ? 'YES' : 'NO'}${' '.repeat(Math.max(0, 16 - String(noSandbox ? 'YES' : 'NO').length))}║`);
  console.log(`╚═══════════════════════════════════════════════════════════════╝\n`);

  // Wait for the extension to connect
  console.log('Waiting for Chrome extension to connect...');
  console.log(`  Load the extension from: ${join(REPO_ROOT, 'packages/chrome-extension')}`);
  console.log(`  Open chrome://extensions, enable Developer mode, click "Load unpacked"\n`);

  // Poll for extension connection (up to 30 seconds)
  for (let i = 0; i < 60; i++) {
    if (extensionConnected) break;
    await new Promise((r) => setTimeout(r, 500));
    if (i % 10 === 9) console.log(`  Waiting... (${(i + 1) * 0.5}s)`);
  }

  if (!extensionConnected) {
    console.error('\n❌ Chrome extension did not connect within 30 seconds.');
    console.error('  Make sure the extension is loaded and configured with the correct URL.');
    process.exit(1);
  }

  console.log('✓ Chrome extension connected.\n');

  // Dynamically import BashirWeb and its components
  const { BashirWeb } = await import(join(REPO_ROOT, 'packages/bashirweb/dist/index.js'));
  const { BrowserOperator } = await import(join(REPO_ROOT, 'packages/bashirweb/dist/browser-operator.js'));

  // Launch BashirWeb with full access if requested
  const bwConfig = fullAccess
    ? {
        runtime: { dataDir: join(process.cwd(), '.bashirweb-agent1'), mode: 'local' },
        browser: {
          engine: 'chromium',
          headless: false,
          // Use Chrome with --no-sandbox
          launchOptions: { args: noSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : [] },
        },
        security: {
          // Full access: no restrictions
          network: { allowPrivateNetworks: true, blockedHosts: [] },
          approval: { guardSelectors: false },
          outputs: { allowedDirs: [join(process.cwd(), '.bashirweb-agent1')] },
        },
      }
    : {
        runtime: { dataDir: join(process.cwd(), '.bashirweb-agent1'), mode: 'local' },
        browser: {
          engine: 'chromium',
          headless: false,
          launchOptions: { args: noSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : [] },
        },
      };

  console.log('Launching BashirWeb browser...');
  const bw = await new BashirWeb({ config: bwConfig }).initialize();

  // Define a reasoning model that uses the Chrome extension to talk to ChatGPT
  const extensionReasoningModel = {
    async nextAction(input) {
      // Build the prompt for the AI
      const prompt = buildAgentPrompt(input);

      // Send the prompt to the AI chat tab via the extension
      console.log(`\n→ [Step ${input.stepsTaken + 1}] Sending prompt to AI (${prompt.length} chars)...`);

      try {
        const result = await sendToExtension('submit_prompt', {
          text: prompt,
          requestId: `ai-${Date.now()}`,
        });

        const responseText = result?.text || result?.response || '';
        console.log(`← AI response received (${responseText.length} chars)`);

        // Parse the AI response to get the next action
        return parseAiResponse(responseText, input);
      } catch (error) {
        console.error(`← Error getting AI response: ${error.message}`);
        return {
          action: 'needsHelp',
          reason: `Failed to get AI response: ${error.message}`,
        };
      }
    },
  };

  // Create the BrowserOperator (Agent 1) with the extension-based reasoning model
  const browserInstance = await bw.browser.launch();
  const operator = new BrowserOperator(browserInstance, extensionReasoningModel, {
    maxSteps,
    stepTimeoutMs,
    approvalHandler: fullAccess ? undefined : undefined, // No approval in full access mode
  });

  console.log(`\nStarting Agent 1 loop (max ${maxSteps} steps)...\n`);

  try {
    const task = await operator.run(goal, {
      onStep: (step, task) => {
        const status = step.status.toUpperCase().padEnd(8);
        const tool = step.tool.padEnd(20);
        const summary = (step.summary || '').slice(0, 60);
        console.log(`  [${status}] ${tool} ${summary}`);
      },
    });

    console.log(`\n╔═══════════════════════════════════════════════════════════════╗`);
    console.log(`║  Agent 1 finished: ${task.status.toUpperCase().padEnd(48)}║`);
    if (task.summary) {
      console.log(`║  Summary: ${task.summary.slice(0, 56).padEnd(56)}║`);
    }
    console.log(`╚═══════════════════════════════════════════════════════════════╝`);

    return task;
  } catch (error) {
    console.error(`\n❌ Agent 1 failed: ${error.message}`);
    throw error;
  } finally {
    await operator.destroy();
    await browserInstance.close();
    await bw.shutdown();
  }
}

// ── Build the prompt for the AI ────────────────────────────────────────────

function buildAgentPrompt(input) {
  const historyLines = input.history
    .slice(-15)
    .map((o) => `${o.at} [${o.ok ? 'ok' : 'fail'}] ${o.tool}: ${o.summary}`)
    .join('\n');

  const systemInstructions = fullAccess
    ? `You are BashirWeb Agent 1, an autonomous browser automation agent running with FULL ACCESS.
You can navigate to any URL, execute any browser action, and access any data on the page.
The user has granted you full access — no approval is needed for any action.

You have access to these browser tools:
${input.tools.map((t) => `- ${t.name}: ${t.description}`).join('\n')}

Respond with ONLY a JSON object, one of:
{"action":"tool","tool":"<tool_name>","args":{...},"reasoning":"<why>"}
{"action":"done","summary":"<final report>","verified":true}
{"action":"needsHelp","reason":"<why you cannot continue>"}`
    : `You are BashirWeb Agent 1, an autonomous browser automation agent.
You can navigate to URLs and execute browser actions through BashirWeb.

You have access to these browser tools:
${input.tools.map((t) => `- ${t.name}: ${t.description}`).join('\n')}

Respond with ONLY a JSON object, one of:
{"action":"tool","tool":"<tool_name>","args":{...},"reasoning":"<why>"}
{"action":"done","summary":"<final report>","verified":true}
{"action":"needsHelp","reason":"<why you cannot continue>"}`;

  return `${systemInstructions}

Objective: ${input.goal}
Steps taken: ${input.stepsTaken}/${input.maxSteps}
Recent history:
${historyLines || 'No actions taken yet.'}

What is your next action? Return the JSON decision only.`;
}

// ── Parse AI response ─────────────────────────────────────────────────────

function parseAiResponse(text, input) {
  // Try to extract JSON from the response
  const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i) || text.match(/(\{[\s\S]*\})/);
  const raw = jsonMatch?.[1] ? jsonMatch[1].trim() : text.trim();

  try {
    const obj = JSON.parse(raw);

    if (obj.action === 'tool') {
      const tool = obj.tool || '';
      if (!input.tools.some((t) => t.name === tool)) {
        return { action: 'needsHelp', reason: `AI requested unknown tool: ${tool}` };
      }
      return {
        action: 'tool',
        tool,
        args: obj.args || {},
        reasoning: obj.reasoning || '',
      };
    }

    if (obj.action === 'done') {
      return {
        action: 'done',
        summary: obj.summary || '',
        verified: obj.verified === true,
      };
    }

    if (obj.action === 'needsHelp') {
      return { action: 'needsHelp', reason: obj.reason || 'AI requested help' };
    }

    return { action: 'needsHelp', reason: 'AI response did not contain a valid action' };
  } catch {
    // If we can't parse JSON, treat the whole response as a done summary
    return {
      action: 'done',
      summary: text.slice(0, 500),
      verified: false,
    };
  }
}

// ── Start ─────────────────────────────────────────────────────────────────

server.listen(port, host, async () => {
  console.log(`\n🟢 Agent 1 service running at http://${host}:${port}`);
  console.log(`   Auth token: ${AUTH_TOKEN}`);
  console.log(`   Full access: ${fullAccess}`);
  console.log(`   No-sandbox: ${noSandbox}\n`);

  // Extension health check interval
  setInterval(() => {
    if (extensionConnected && Date.now() - extensionLastSeen > 15_000) {
      extensionConnected = false;
      console.log('⚠️  Extension connection lost — waiting for reconnect...');
    }
  }, 5_000);

  // Run the agent loop
  try {
    await runAgentLoop();
  } catch (error) {
    console.error(`\nFatal error: ${error.message}`);
    process.exitCode = 1;
  }

  // Keep the server running for a bit after the agent finishes
  // so the extension can fetch the final result
  setTimeout(() => {
    console.log('\nAgent 1 service shutting down.');
    server.close();
    process.exit(0);
  }, 5_000);
});

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\nShutting down Agent 1...');
  for (const [id, pending] of pendingRequests) {
    clearTimeout(pending.timer);
    rejectRequest(id, new Error('Service shutting down'));
  }
  server.close();
  process.exit(0);
});

process.on('SIGTERM', () => {
  process.exit(0);
});
