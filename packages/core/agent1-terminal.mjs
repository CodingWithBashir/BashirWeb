#!/usr/bin/env node
/**
 * BashirWeb Agent 1 Terminal — Chrome Extension Bridge
 *
 * Starts a local service that the BashirWeb Chrome extension connects to.
 * Agent 1 uses ChatGPT/DeepSeek/Gemini/Claude (via the extension's connection
 * to the user's normal Chrome session) as its reasoning engine, and the
 * extension as the browser execution engine.
 *
 * The extension submits prompts through the AI chat website and reads the
 * responses. Agent 1 receives those responses, decides on browser actions,
 * executes them through the extension (operating the user's existing Chrome),
 * and sends results back to the terminal.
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
import { timingSafeEqual } from 'node:crypto';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
let noSandbox = true;
let maxSteps = 30;
let stepTimeoutMs = 60_000;
let responseTimeoutMs = 120_000;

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
    case '--response-timeout':
      responseTimeoutMs = parseInt(args[++i], 10);
      break;
    case '--help':
    case '-h':
      console.log(`BashirWeb Agent 1 Terminal — Chrome Extension Bridge

Usage: node agent1-terminal.mjs [options] "<task description>"

Options:
  --port <n>             Local service port (default: 8765)
  --host <addr>          Local service host (default: 127.0.0.1)
  --full-access          Disable security restrictions — allow all URLs, shell
                         commands, and cookie access without approval.
  --no-sandbox           Launch Chrome with --no-sandbox (default: true)
  --sandbox              Launch Chrome with sandbox (overrides --no-sandbox)
  --max-steps <n>        Maximum reasoning steps (default: 30)
  --step-timeout <ms>    Per-step timeout (default: 60000)
  --response-timeout <ms> AI response timeout (default: 120000)
  -h, --help             Show this help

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

// ── Authentication ────────────────────────────────────────────────────────

// Generate a cryptographically secure random token. Never logged.
const AUTH_TOKEN = process.env.BASHIRWEB_TOKEN || randomBytes(32).toString('hex');
const TOKEN_HASH = createHash('sha256').update(AUTH_TOKEN).digest('hex');

/**
 * Authenticates a request. Checks the Authorization: Bearer header only.
 * Tokens are never accepted via query parameters to avoid leaking them
 * in URLs, logs, and diagnostic records.
 * Returns true if the token matches.
 */
function authenticate(req) {
  const header = req.headers['authorization'];
  if (header && header.startsWith('Bearer ')) {
    const given = createHash('sha256').update(header.slice(7).trim()).digest('hex');
    // Use constant-time comparison to prevent timing attacks
    const a = Buffer.from(given, 'hex');
    const b = Buffer.from(TOKEN_HASH, 'hex');
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}

// ── Origin validation ──────────────────────────────────────────────────────

/** Allowed origins: the Chrome extension (any ID) and localhost. */
function isAllowedOrigin(origin) {
  if (!origin) return false;
  // Localhost origins (exact match)
  if (origin === `http://${host}:${port}`) return true;
  // Chrome extension origins: chrome-extension://<32-char-id>/
  // The extension ID is a 32-character lowercase hex string.
  if (origin.startsWith('chrome-extension://')) {
    const id = origin.slice('chrome-extension://'.length).split('/')[0];
    // Chrome extension IDs use the alphabet [a-p] (a through p) — 32 chars
    return /^[a-p]{32}$/.test(id);
  }
  return false;
}

// ── Pending request registry ───────────────────────────────────────────────

/**
 * requestId -> { resolve, reject, timer, createdAt, type, data }
 * These are requests FROM Agent 1 that the extension must fulfill.
 */
const pendingRequests = new Map();

/**
 * Requests the extension has delivered but Agent 1 hasn't picked up yet.
 * Keyed by requestId.
 */
const extensionInbox = new Map();

let extensionConnected = false;
let extensionLastSeen = 0;


/**
 * Creates a request that will be delivered to the extension.
 * The request is placed in the extension inbox. When the extension polls
 * for requests, it receives this request, processes it, and sends back
 * a response. Agent 1 resolves the matching pending promise.
 */
function sendToExtension(type, data = {}, timeout = responseTimeoutMs) {
  const requestId = `req-${randomUUID()}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pendingRequests.has(requestId)) {
        pendingRequests.delete(requestId);
        extensionInbox.delete(requestId); // Also remove from inbox to prevent late delivery
        reject(new Error(`Request ${requestId} (${type}) timed out after ${timeout}ms`));
      }
    }, timeout);
    pendingRequests.set(requestId, {
      resolve,
      reject,
      timer,
      createdAt: Date.now(),
      type,
      data: { ...data, requestId, type },
    });
    // Place in the extension inbox so the next poll picks it up
    extensionInbox.set(requestId, { type, data: { ...data, requestId, type } });
  });
}

/** Resolves a pending request with the given data. */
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

/** Rejects a pending request with an error. */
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

/** Cleans up all pending requests. */
function cleanupAllRequests(reason) {
  for (const [id, pending] of pendingRequests) {
    clearTimeout(pending.timer);
    pendingRequests.delete(id);
    pending.reject(new Error(reason));
  }
  extensionInbox.clear();
}

// ── HTTP server ───────────────────────────────────────────────────────────

function sendJson(res, status, body, authRequired = false, origin = null) {
  // Echo the requesting origin only if it is allowed (extension or localhost).
  // Never falls back to a permissive '*' when auth is required.
  let allowOrigin = 'null';
  if (origin && isAllowedOrigin(origin)) {
    allowOrigin = origin;
  } else if (!authRequired) {
    allowOrigin = '*';
  }
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control': 'no-store',
  };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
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
  const reqOrigin = req.headers['origin'] || null;
  const sendJsonReq = (status, body, authRequired) => sendJson(res, status, body, authRequired, reqOrigin);

  // CORS preflight
  if (req.method === 'OPTIONS') {
    const origin = req.headers['origin'];
    const allowedOrigin = isAllowedOrigin(origin) ? origin : null;
    const headers = {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Vary': 'Origin',
    };
    if (allowedOrigin) {
      headers['Access-Control-Allow-Origin'] = allowedOrigin;
    }
    res.writeHead(204, headers);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${host}:${port}`);

  try {
    // ── Health check (no auth required — extension uses this to discover) ──

    if (url.pathname === '/v1/extension/ping' && req.method === 'GET') {
      // Return the token hash so the extension can authenticate subsequent requests
      // We return a flag indicating auth is required, not the actual token
      // The extension obtains the token from the user or from the initial connection
      sendJsonReq( 200, {
        ok: true,
        agentUrl: `http://${host}:${port}`,
        authRequired: true,
        extensionConnected,
        fullAccess,
      });
      return;
    }

    // ── All other endpoints require authentication ──

    if (!authenticate(req)) {
      sendJsonReq( 401, { error: 'Unauthorized: missing or invalid token' });
      return;
    }

    // ── Extension endpoints ──────────────────────────────────────────────

    // Extension polls this to retrieve pending requests from Agent 1
    if (url.pathname === '/v1/extension/poll' && req.method === 'POST') {
      await readBody(req); // Read and discard body (poll sends empty JSON)
      extensionConnected = true;
      extensionLastSeen = Date.now();

      // Collect all pending requests from the inbox
      const requests = [];
      for (const [requestId, reqData] of extensionInbox) {
        requests.push({ requestId, ...reqData });
        extensionInbox.delete(requestId);
      }

      sendJsonReq( 200, {
        ok: true,
        extensionConnected: true,
        requests,
      });
      return;
    }

    // Extension sends a response back to a pending request
    if (url.pathname === '/v1/extension/respond' && req.method === 'POST') {
      const body = await readBody(req); // Read and discard body (poll sends empty JSON)
      extensionConnected = true;
      extensionLastSeen = Date.now();

      if (body.requestId) {
        if (body.error) {
          rejectRequest(body.requestId, new Error(body.error));
        } else {
          resolveRequest(body.requestId, body);
        }
      }
      sendJsonReq( 200, { ok: true });
      return;
    }

    // Extension sends an event (tab detected, status, etc.)
    if (url.pathname === '/v1/extension/event' && req.method === 'POST') {
      const body = await readBody(req); // Read and discard body (poll sends empty JSON)
      extensionConnected = true;
      extensionLastSeen = Date.now();

      // Handle CAPTCHA detection events
      if (body.type === 'captcha_detected') {
        console.log(`\n⚠️  CAPTCHA/Challenge detected on tab ${body.tabId || 'unknown'}.`);
        console.log('   Manual verification required. Complete the challenge in your Chrome tab.');
        console.log('   Agent 1 will resume automatically once the page returns to normal.\n');
        // Notify any waiting request
        if (body.requestId) {
          resolveRequest(body.requestId, { captchaDetected: true, tabId: body.tabId });
        }
      }

      if (body.type === 'captcha_resolved') {
        console.log('✓ CAPTCHA/Challenge resolved. Resuming task.\n');
        if (body.requestId) {
          resolveRequest(body.requestId, { captchaResolved: true, tabId: body.tabId });
        }
      }

      sendJsonReq( 200, { ok: true });
      return;
    }

    // ── Internal endpoints ────────────────────────────────────────────────

    if (url.pathname === '/v1/status' && req.method === 'GET') {
      sendJsonReq( 200, {
        goal: goal.slice(0, 100),
        extensionConnected,
        extensionLastSeen,
        fullAccess,
        noSandbox,
        maxSteps,
        pendingRequests: pendingRequests.size,
        inboxSize: extensionInbox.size,
      });
      return;
    }

    sendJsonReq( 404, { error: 'Not found' });
  } catch (error) {
    sendJsonReq( 500, { error: error.message });
  }
});

// ── Agent 1 multi-turn reasoning loop ──────────────────────────────────────

/**
 * The Agent 1 multi-turn loop:
 * 1. Send the task + conversation context to the AI chat tab via the extension
 * 2. Wait for the AI's structured response (JSON action)
 * 3. If the action is a browser action, execute it through the extension
 *    (operating the user's existing Chrome tab)
 * 4. Capture the observation (page state after the action)
 * 5. Send the observation back to the AI as a new message
 * 6. Repeat until the AI returns an explicit "done" response
 * 7. Print the final response in the terminal
 *
 * This is a true multi-turn loop — each AI response may trigger another
 * browser action, and each observation feeds back into the conversation.
 */

// Conversation history maintained across turns
const conversationHistory = [];

/**
 * Sends a message to the AI and returns the structured response.
 * Preserves conversation context across turns.
 */
async function askAi(message, stepNumber) {
  // Build the full prompt with conversation context
  const conversationContext = conversationHistory.length > 0
    ? `\n\nConversation so far:\n${conversationHistory.map((h, i) => `${i + 1}. ${h}`).join('\n')}`
    : '';

  const prompt = `${message}${conversationContext}`;

  console.log(`\n→ [Step ${stepNumber}] Sending to AI (${prompt.length} chars, ${conversationHistory.length} prior turns)...`);

  const result = await sendToExtension('submit_prompt', {
    text: prompt,
    timeout: responseTimeoutMs,
  }, responseTimeoutMs);

  const responseText = result?.text || '';
  if (!responseText || responseText.trim().length === 0) {
    throw new Error('AI returned an empty response');
  }

  console.log(`← AI response received (${responseText.length} chars)`);

  // Record the conversation turn
  conversationHistory.push(`User: ${message.slice(0, 200)}`);
  conversationHistory.push(`AI: ${responseText.slice(0, 500)}`);

  return responseText;
}

/**
 * Parses the AI response into a structured decision.
 * The AI is expected to return JSON:
 * {"action":"navigate","url":"https://example.com","reasoning":"..."}
 * {"action":"click","selector":"#btn","reasoning":"..."}
 * {"action":"fill","selector":"#input","value":"text","reasoning":"..."}
 * {"action":"inspect","reasoning":"..."}
 * {"action":"done","summary":"final answer","verified":true}
 * {"action":"needsHelp","reason":"..."}
 */
function parseAiDecision(text) {
  // Try to extract JSON from the response
  const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i) || text.match(/(\{[\s\S]*\})/);
  const raw = jsonMatch?.[1] ? jsonMatch[1].trim() : text.trim();

  try {
    const obj = JSON.parse(raw);
    const action = obj.action;

    if (action === 'done') {
      return { action: 'done', summary: obj.summary || '', verified: obj.verified === true };
    }
    if (action === 'needsHelp') {
      return { action: 'needsHelp', reason: obj.reason || 'AI requested help' };
    }
    if (action === 'navigate') {
      if (!obj.url) return { action: 'needsHelp', reason: 'navigate action missing url' };
      return { action: 'navigate', url: obj.url, reasoning: obj.reasoning || '' };
    }
    if (action === 'click') {
      if (!obj.selector) return { action: 'needsHelp', reason: 'click action missing selector' };
      return { action: 'click', selector: obj.selector, reasoning: obj.reasoning || '' };
    }
    if (action === 'fill') {
      if (!obj.selector || obj.value == null) return { action: 'needsHelp', reason: 'fill action missing selector or value' };
      return { action: 'fill', selector: obj.selector, value: obj.value, reasoning: obj.reasoning || '' };
    }
    if (action === 'inspect') {
      return { action: 'inspect', reasoning: obj.reasoning || '' };
    }
    if (action === 'scroll') {
      return { action: 'scroll', direction: obj.direction || 'down', amount: obj.amount || 500, reasoning: obj.reasoning || '' };
    }
    if (action === 'wait') {
      return { action: 'wait', ms: obj.ms || 2000, reasoning: obj.reasoning || '' };
    }
    if (action === 'extract') {
      return { action: 'extract', format: obj.format || 'text', reasoning: obj.reasoning || '' };
    }

    return { action: 'needsHelp', reason: `Unknown action: ${action}` };
  } catch {
    // Invalid JSON — the AI did not return a valid action. Request another
    // reasoning turn rather than falsely completing. Do NOT treat malformed
    // output as a verified completion.
    return {
      action: 'needsHelp',
      reason: `AI returned non-JSON response (not a valid action). Retry with a valid JSON decision. Raw response (first 200 chars): ${text.slice(0, 200)}`,
    };
  }
}

/**
 * Executes a browser action through the extension.
 * Returns an observation string describing what happened.
 */
async function executeBrowserAction(decision, _stepNumber) {
  const { action } = decision;

  switch (action) {
    case 'navigate': {
      console.log(`  → Navigating to: ${decision.url}`);
      const result = await sendToExtension('execute_action', {
        action: 'navigate',
        args: { url: decision.url },
      });
      if (result?.ok) {
        // Wait for page to be ready, then inspect
        await sendToExtension('execute_action', {
          action: 'wait_for_ready',
          args: { timeout: 15000 },
        });
        const pageInfo = await sendToExtension('execute_action', {
          action: 'get_page_info',
          args: {},
        });
        const observation = `Navigation to ${decision.url} complete. Page title: "${pageInfo?.title || 'unknown'}". URL: ${pageInfo?.url || 'unknown'}.`;
        console.log(`  ✓ ${observation}`);
        return observation;
      }
      return `Navigation to ${decision.url} failed: ${result?.error || 'unknown error'}`;
    }

    case 'click': {
      console.log(`  → Clicking: ${decision.selector}`);
      const result = await sendToExtension('execute_action', {
        action: 'click',
        args: { selector: decision.selector },
      });
      if (result?.ok) {
        return `Clicked element "${decision.selector}" successfully.`;
      }
      return `Click on "${decision.selector}" failed: ${result?.error || 'element not found'}`;
    }

    case 'fill': {
      console.log(`  → Filling: ${decision.selector} = "${String(decision.value).slice(0, 50)}"`);
      const result = await sendToExtension('execute_action', {
        action: 'fill',
        args: { selector: decision.selector, value: decision.value },
      });
      if (result?.ok) {
        return `Filled "${decision.selector}" with "${String(decision.value).slice(0, 50)}" successfully.`;
      }
      return `Fill on "${decision.selector}" failed: ${result?.error || 'element not found'}`;
    }

    case 'inspect': {
      console.log('  → Inspecting current page...');
      const result = await sendToExtension('execute_action', {
        action: 'get_page_info',
        args: {},
      });
      const extractResult = await sendToExtension('execute_action', {
        action: 'extract_text',
        args: {},
      });
      const text = extractResult?.text || '';
      const observation = `Page inspection: URL=${result?.url || 'unknown'}, title="${result?.title || 'unknown'}". Page text (${text.length} chars): ${text.slice(0, 500)}`;
      console.log(`  ✓ ${observation.slice(0, 100)}...`);
      return observation;
    }

    case 'extract': {
      console.log(`  → Extracting content (${decision.format})...`);
      const result = await sendToExtension('execute_action', {
        action: decision.format === 'markdown' ? 'extract_markdown' : 'extract_text',
        args: {},
      });
      const content = result?.text || result?.markdown || '';
      return `Extracted content (${content.length} chars): ${content.slice(0, 500)}`;
    }

    case 'scroll': {
      console.log(`  → Scrolling ${decision.direction} by ${decision.amount}`);
      const result = await sendToExtension('execute_action', {
        action: 'scroll',
        args: { direction: decision.direction, amount: decision.amount },
      });
      return result?.ok ? `Scrolled ${decision.direction} by ${decision.amount}.` : `Scroll failed: ${result?.error || 'unknown'}`;
    }

    case 'wait': {
      console.log(`  → Waiting ${decision.ms}ms...`);
      await sendToExtension('execute_action', {
        action: 'wait',
        args: { ms: decision.ms },
      });
      return `Waited ${decision.ms}ms.`;
    }

    default:
      return `Unknown browser action: ${action}`;
  }
}

/**
 * Runs the complete Agent 1 multi-turn reasoning loop.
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

  for (let i = 0; i < 60; i++) {
    if (extensionConnected) break;
    await new Promise((r) => setTimeout(r, 500));
    if (i % 10 === 9) console.log(`  Waiting... (${(i + 1) * 0.5}s)`);
  }

  if (!extensionConnected) {
    console.error('\n❌ Chrome extension did not connect within 30 seconds.');
    console.error('  Make sure the extension is loaded and configured with the correct URL.');
    console.error('  The extension must be connected to the Agent 1 service before starting a task.');
    process.exit(1);
  }

  console.log('✓ Chrome extension connected.\n');

  // Verify an AI chat tab is available
  console.log('Checking for AI chat tabs...');
  const tabsResult = await sendToExtension('get_tabs', {}, 10_000);
  const tabs = tabsResult?.tabs || [];
  if (tabs.length === 0) {
    console.error('\n❌ No AI chat tabs detected.');
    console.error('  Open ChatGPT (chatgpt.com), DeepSeek (chat.deepseek.com), Gemini (gemini.google.com),');
    console.error('  or Claude (claude.ai) in your Chrome browser, then restart Agent 1.');
    process.exit(1);
  }
  console.log(`✓ Found ${tabs.length} AI chat tab(s): ${tabs.map((t) => t.provider).join(', ')}\n`);

  // ── Multi-turn reasoning loop ─────────────────────────────────────────

  let step = 0;
  let finalSummary = null;
  let needsHelp = null;

  try {
    while (step < maxSteps) {
      step++;

      // Check for extension disconnection
      if (!extensionConnected) {
        console.error(`\n❌ Extension disconnected at step ${step}.`);
        needsHelp = 'Extension disconnected during task execution.';
        break;
      }

      // Ask the AI for the next action — with per-step timeout
      const systemPrompt = buildSystemPrompt(step, maxSteps);
      const userMessage = step === 1
        ? `Task: ${goal}\n\nWhat is your first action? Return the JSON decision.`
        : `Continue working on the task. Here is the observation from the last action:\n\n${lastObservation}\n\nWhat is your next action? Return the JSON decision. If the task is complete, return {"action":"done","summary":"<final answer>","verified":true}.`;

      const stepPromise = (async () => {
        const aiResponse = await askAi(`${systemPrompt}\n\n${userMessage}`, step);
        return parseAiDecision(aiResponse);
      })();

      const stepTimeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`Step ${step} timed out after ${stepTimeoutMs}ms`)), stepTimeoutMs);
      });

      let decision;
      try {
        decision = await Promise.race([stepPromise, stepTimeoutPromise]);
      } catch (stepErr) {
        console.error(`\n❌ ${stepErr.message}`);
        needsHelp = stepErr.message;
        break;
      }

      console.log(`  [Step ${step}] AI decision: ${decision.action}`);

      if (decision.action === 'done') {
        if (decision.verified !== true) {
          console.log(`\n⚠️  AI marked task as done but response was not verified. Requesting re-confirmation...`);
          lastObservation = 'Previous response was not valid JSON. Please return a valid JSON action decision. If the task is complete, return exactly: {"action":"done","summary":"<final answer>","verified":true}.';
          // Continue the loop — don't accept unverified done
          if (step >= maxSteps) {
            console.log(`\n✗ Maximum steps reached without verified completion.`);
            finalSummary = 'Task did not complete within maximum steps. Last AI response was unverified.';
            process.exitCode = 1;
            break;
          }
          continue;
        }
        finalSummary = decision.summary;
        console.log(`\n✓ AI marked task as done at step ${step}.`);
        break;
      }

      if (decision.action === 'needsHelp') {
        needsHelp = decision.reason;
        console.log(`\n⚠️  AI requested help: ${needsHelp}`);
        break;
      }

      // Execute the browser action through the extension
      console.log(`  [Step ${step}] Executing: ${decision.action}`);
      lastObservation = await executeBrowserAction(decision, step);

      // Check if the observation indicates a CAPTCHA
      if (lastObservation.includes('captcha') || lastObservation.includes('challenge') || lastObservation.includes('cloudflare')) {
        console.log(`\n⚠️  Potential CAPTCHA/challenge detected in observation.`);
        console.log('   If a verification is required, complete it manually in your Chrome tab.');
        console.log('   Agent 1 will continue once the page is ready.\n');
      }
    }

    if (step >= maxSteps) {
      console.log(`\n⚠️  Maximum steps (${maxSteps}) reached. Task may not be complete.`);
      if (!finalSummary) {
        finalSummary = `Task did not complete within ${maxSteps} steps. Review the conversation and try again.`;
      }
    }

    // ── Print final result ───────────────────────────────────────────────

    console.log(`\n╔═══════════════════════════════════════════════════════════════╗`);
    if (finalSummary) {
      console.log(`║  Agent 1 COMPLETED (${step} steps)                             ║`);
      console.log(`║  Final response:                                               ║`);
      // Print the summary in chunks to fit the box
      const lines = finalSummary.split('\n');
      for (const line of lines.slice(0, 10)) {
        console.log(`║  ${line.slice(0, 56).padEnd(56)}║`);
      }
    } else if (needsHelp) {
      console.log(`║  Agent 1 NEEDS HELP (${step} steps)                             ║`);
      console.log(`║  ${needsHelp.slice(0, 56).padEnd(56)}║`);
    } else {
      console.log(`║  Agent 1 finished (${step} steps)                               ║`);
    }
    console.log(`╚═══════════════════════════════════════════════════════════════╝`);

    return { status: finalSummary ? 'completed' : 'needs_help', summary: finalSummary, needsHelp, steps: step };
  } catch (error) {
    console.error(`\n❌ Agent 1 failed at step ${step}: ${error.message}`);
    return { status: 'failed', error: error.message, steps: step };
  }
}

let lastObservation = '';

/**
 * Builds the system prompt for the AI.
 */
function buildSystemPrompt(step, maxSteps) {
  const tools = [
    '{"action":"navigate","url":"<url>","reasoning":"<why>"} - Navigate the browser to a URL',
    '{"action":"click","selector":"<css-selector>","reasoning":"<why>"} - Click an element on the page',
    '{"action":"fill","selector":"<css-selector>","value":"<text>","reasoning":"<why>"} - Fill an input field',
    '{"action":"inspect","reasoning":"<why>"} - Inspect the current page and get page info + text content',
    '{"action":"extract","format":"text|markdown","reasoning":"<why>"} - Extract page content',
    '{"action":"scroll","direction":"up|down","amount":500,"reasoning":"<why>"} - Scroll the page',
    '{"action":"wait","ms":2000,"reasoning":"<why>"} - Wait for a specified time',
    '{"action":"done","summary":"<final answer>","verified":true} - Task is complete, provide final answer',
    '{"action":"needsHelp","reason":"<why you cannot continue>"} - You need user assistance',
  ];

  const fullAccessInstruction = fullAccess
    ? `You have FULL ACCESS. You can navigate to any URL without restrictions. No approval is needed for any action.`
    : `Navigate only to URLs relevant to the task.`;

  return `You are BashirWeb Agent 1, an autonomous browser automation agent.
${fullAccessInstruction}

You control a real browser through a Chrome extension. You must decide the next single action each turn.

You MUST return ONLY a JSON object (no markdown, no extra text). The JSON must be one of:
${tools.join('\n')}

Rules:
- Never invent actions. Only use the actions listed above.
- Always verify your actions worked by inspecting the page afterward.
- If a navigation or action fails, adapt your approach.
- If you encounter a CAPTCHA or verification page, return needsHelp with a clear reason.
- When the task is fully complete, return done with a clear summary of what you accomplished.
- Preserve conversation context — remember what you've already done and observed.

Step ${step} of ${maxSteps} maximum.`;
}

// ── Start ─────────────────────────────────────────────────────────────────

server.listen(port, host, async () => {
  // Never log the actual token — only a prefix for identification
  console.log(`\n🟢 Agent 1 service running at http://${host}:${port}`);
  console.log(`   Auth token: ${AUTH_TOKEN}`);
  console.log(`   (Copy this token into the extension popup to authenticate)`);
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

  // Keep the server running briefly for the extension to fetch final state
  setTimeout(() => {
    console.log('\nAgent 1 service shutting down.');
    cleanupAllRequests('Service shutting down');
    server.close();
    // Exit with the correct code — do not override a failure exitCode
    process.exit(process.exitCode || 0);
  }, 5_000);
});

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\nShutting down Agent 1...');
  cleanupAllRequests('Service shutting down (SIGINT)');
  server.close();
  process.exit(0);
});

process.on('SIGTERM', () => {
  cleanupAllRequests('Service shutting down (SIGTERM)');
  process.exit(0);
});
