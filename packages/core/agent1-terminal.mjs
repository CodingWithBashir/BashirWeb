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
import { createHash, randomUUID, randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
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
let stepTimeoutMs = 180_000;
let responseTimeoutMs = 180_000;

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

Usage: node agent1-terminal.mjs [options]

Options:
  --port <n>             Local service port (default: 8765)
  --host <addr>          Local service host (default: 127.0.0.1)
  --full-access          Disable security restrictions — allow all URLs, shell
                         commands, and cookie access without approval.
  --no-sandbox           Launch Chrome with --no-sandbox (default: true)
  --sandbox              Launch Chrome with sandbox (overrides --no-sandbox)
  --max-steps <n>        Maximum reasoning steps (default: 30)
  --step-timeout <ms>    Per-step timeout (default: 180000)
  --response-timeout <ms> AI response timeout (default: 180000)
  -h, --help             Show this help

The Chrome extension must be loaded from packages/chrome-extension/ and
connected to this service. Open your preferred AI website in Chrome and select
its tab in the extension. Then enter tasks at the BashirWeb> prompt.`);
      process.exit(0);
      break;
    default:
      if (!args[i].startsWith('--') && !goal) {
        goal = args[i];
      }
  }
}

// ── Authentication ────────────────────────────────────────────────────────
const TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*+-_';
function createAuthToken(length = 10) {
  return Array.from({ length }, () => TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)]).join('');
}
const AUTH_TOKEN = process.env.BASHIRWEB_TOKEN || createAuthToken();
if (AUTH_TOKEN.length !== 10) throw new Error('BASHIRWEB_TOKEN must contain exactly 10 characters.');
const TOKEN_HASH = createHash('sha256').update(AUTH_TOKEN).digest('hex');

function copyTokenToClipboard(token) {
  const commands = process.platform === 'darwin' ? [['pbcopy', []]]
    : process.platform === 'win32' ? [['clip', []]]
    : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];
  for (const [command, args] of commands) {
    try {
      const result = spawnSync(command, args, { input: token, encoding: 'utf8', stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000 });
      if (!result.error && result.status === 0) return command;
    } catch {
      // Continue to the next clipboard utility if this one is unavailable.
    }
  }
  return null;
}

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

/**
 * The selected AI website owns conversation history. Do not append a
 * duplicate local transcript to every prompt.
 */
async function askAi(message, stepNumber) {
  console.log(`\n→ [Step ${stepNumber}] Sending message to selected AI (${message.length} chars)...`);
  const result = await sendToExtension('submit_prompt', { text: message, timeout: responseTimeoutMs }, responseTimeoutMs);
  const responseText = result?.text || '';
  if (!responseText.trim()) throw new Error('AI returned an empty response');
  console.log(`← AI response received (${responseText.length} chars)`);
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
        if (result.ready === false) {
          return `Navigation to ${decision.url} opened a tab, but the page executor is not ready. Check website permission or loading state.`;
        }
        const pageInfo = await sendToExtension('execute_action', { action: 'get_page_info', args: {} });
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
async function runAgentLoop(task) {
  goal = task;
  lastObservation = '';
  console.log(`\n╔═══════════════════════════════════════════════════════════════╗`);
  console.log(`║  BashirWeb Agent 1 — Chrome Extension Bridge                  ║`);
  console.log(`╠═══════════════════════════════════════════════════════════════╣`);
  console.log(`║  Task: ${goal.slice(0, 54).padEnd(54)}║`);
  console.log(`║  Port: ${port}  Full Access: ${fullAccess ? 'YES' : 'NO'}  No-Sandbox: ${noSandbox ? 'YES' : 'NO'}${' '.repeat(Math.max(0, 16 - String(noSandbox ? 'YES' : 'NO').length))}║`);
  console.log(`╚═══════════════════════════════════════════════════════════════╝\n`);

  if (!extensionConnected) {
    console.error('Extension disconnected. Reconnect it in the extension popup before continuing.');
    return { status: 'disconnected', steps: 0 };
  }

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
      const userMessage = step === 1
        ? `${buildSystemPrompt(step, maxSteps)}\n\nNEW TASK: ${goal}\nPlan the task, then return only your first JSON action.`
        : `The last browser action produced this observation:\n\n${lastObservation}\n\nAnalyse it and decide the next action. Return only one JSON action. If complete, return {"action":"done","summary":"<final answer>","verified":true}.`;
      const stepPromise = askAi(userMessage, step).then(parseAiDecision);
      let timeoutHandle;
      const stepTimeoutPromise = new Promise((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error(`Step ${step} timed out after ${stepTimeoutMs}ms`)), stepTimeoutMs);
      });

      let decision;
      try {
        decision = await Promise.race([stepPromise, stepTimeoutPromise]);
      } catch (stepErr) {
        console.error(`\n❌ ${stepErr.message}`);
        needsHelp = stepErr.message;
        break;
      } finally {
        clearTimeout(timeoutHandle);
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

      // Execute the AI-selected browser action. Failures are observations too:
      // send them back to the AI so it can analyse and choose the next step.
      console.log(`  [Step ${step}] Executing: ${decision.action}`);
      try {
        lastObservation = await executeBrowserAction(decision, step);
      } catch (actionError) {
        lastObservation = `Browser action "${decision.action}" failed: ${actionError.message}. No successful action is being reported. Analyse this failure and decide what to do next.`;
        console.error(`  ✗ ${lastObservation}`);
      }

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
  console.log(`\n🟢 BashirWeb Agent 1 service running at http://${host}:${port}`);
  console.log(`   Authentication token: ${AUTH_TOKEN}`);
  const copiedWith = copyTokenToClipboard(AUTH_TOKEN);
  if (copiedWith) console.log(`   ✓ Token copied to clipboard using ${copiedWith}.`);
  else console.log('   ⚠ Clipboard utility unavailable. Copy the token above manually (wl-copy, xclip or xsel can enable auto-copy).');
  console.log(`   Extension directory: ${join(REPO_ROOT, 'packages/chrome-extension')}`);
  console.log('   Paste the token into the extension popup and press Connect.\n');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const heartbeat = setInterval(() => {
    if (extensionConnected && Date.now() - extensionLastSeen > 75_000) {
      extensionConnected = false;
      console.log('\n⚠️  Extension connection lost — reconnect in the popup.');
    }
  }, 5_000);

  try {
    console.log('Waiting for extension authentication...');
    while (!extensionConnected) await new Promise((resolve) => setTimeout(resolve, 250));

    console.log('\n✓ Extension authenticated and connected.');
    console.log('Open an AI website in Chrome, activate its tab or select it in the extension popup.');
    console.log('Enter tasks below. Type "help" for commands or "exit" to stop.\n');

    if (goal.trim()) await runAgentLoop(goal.trim());

    while (true) {
      let task;
      try { task = (await rl.question('BashirWeb> ')).trim(); } catch { break; }
      if (!task) continue;
      if (['exit', 'quit'].includes(task.toLowerCase())) break;
      if (task.toLowerCase() === 'help') {
        console.log('Enter a browser task. Commands: help, exit, quit.\n');
        continue;
      }
      if (!extensionConnected) {
        console.log('Extension is disconnected. Reconnect it before submitting a task.\n');
        continue;
      }
      try { await runAgentLoop(task); }
      catch (error) { console.error(`\nTask failed: ${error.message}`); }
      console.log('');
    }
  } catch (error) {
    console.error(`\nFatal Agent 1 error: ${error.message}`);
    process.exitCode = 1;
  } finally {
    clearInterval(heartbeat);
    rl.close();
    cleanupAllRequests('Agent 1 shutting down');
    server.close();
    console.log('\nBashirWeb Agent 1 stopped.');
  }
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
