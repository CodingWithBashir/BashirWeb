/**
 * Agent 1 Terminal — Chrome Extension Bridge (library module)
 *
 * Exposes `startAgent1Terminal()` which starts a local HTTP bridge service that
 * the BashirWeb Chrome extension connects to. Agent 1 uses ChatGPT/DeepSeek/
 * Gemini/Claude (via the extension's connection to the user's normal Chrome
 * session) as its reasoning engine, and the extension as the browser execution
 * engine.
 *
 * Users write their own code that imports this from `bashirweb`:
 *
 * ```ts
 * import { startAgent1Terminal } from 'bashirweb';
 *
 * await startAgent1Terminal({
 *   fullAccess: true,
 *   noSandbox: true,
 *   port: 8765,
 * });
 * ```
 *
 * The function:
 * 1. Starts a local HTTP bridge (ping/poll/respond/event protocol)
 * 2. Generates a short auth token (~10 chars, numbers + symbols)
 * 3. Auto-copies the token to the clipboard and displays it
 * 4. Waits for the extension to connect (user pastes token in extension popup)
 * 5. Shows an interactive `Bashirweb>` prompt
 * 6. Each question is sent to the AI chat tab via the extension; the AI returns
 *    JSON actions (navigate, click, fill, inspect, extract, done, ...); Agent 1
 *    executes them through the extension and feeds observations back
 * 7. Multi-turn: the user can ask another question after each task completes
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as readline from 'node:readline';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

// ── Types ──────────────────────────────────────────────────────────────────

export interface Agent1TerminalOptions {
  /** Local service port (default: 8765). */
  port?: number;
  /** Local service host (default: 127.0.0.1). */
  host?: string;
  /** Disable security restrictions — allow all URLs, shell commands, cookie access. */
  fullAccess?: boolean;
  /** Launch Chrome with --no-sandbox (default: true). */
  noSandbox?: boolean;
  /** Maximum reasoning steps per task (default: 30). */
  maxSteps?: number;
  /** Per-step timeout in ms (default: 60000). */
  stepTimeoutMs?: number;
  /** AI response timeout in ms (default: 120000). */
  responseTimeoutMs?: number;
  /** Print extra debug output (default: false). */
  debug?: boolean;
  /** Called for every log line (useful for custom UIs). */
  onLog?: (line: string) => void;
}

export interface Agent1TaskResult {
  status: 'completed' | 'needs_help' | 'failed';
  summary: string | null;
  needsHelp: string | null;
  steps: number;
}

// ── Short token generation ────────────────────────────────────────────────

/**
 * Generates a short, human-readable auth token: ~10 characters from a
 * URL-safe alphabet of numbers and symbols (no ambiguous chars like 0/O/1/l).
 */
function generateShortToken(length = 10): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789@#$%&*+-=?';
  const bytes = randomBytes(length);
  let token = '';
  for (let i = 0; i < length; i++) {
    token += alphabet[bytes[i]! % alphabet.length];
  }
  return token;
}

// ── Clipboard helper ──────────────────────────────────────────────────────

/**
 * Copies text to the system clipboard. Tries multiple methods and falls
 * back gracefully if none are available. Always returns immediately —
 * clipboard is a convenience only; the token is already displayed in
 * the terminal.
 */
async function copyToClipboard(text: string): Promise<boolean> {
  // Run all attempts in parallel with a short timeout. This prevents
  // any single clipboard tool from blocking startup (e.g. xclip waits
  // for stdin when invoked without a pipe, which would hang forever).
  const attempts: Promise<boolean>[] = [
    // xclip (Linux)
    import('node:child_process').then(({ spawn }) =>
      new Promise<boolean>((resolve) => {
        const proc = spawn('xclip', ['-selection', 'clipboard'], {
          stdio: ['pipe', 'ignore', 'ignore'],
        });
        const timer = setTimeout(() => {
          try { proc.kill(); } catch { /* ignore */ }
          resolve(false);
        }, 1000);
        proc.on('error', () => { clearTimeout(timer); resolve(false); });
        proc.on('exit', (code) => {
          clearTimeout(timer);
          resolve(code === 0);
        });
        proc.stdin?.write(text);
        proc.stdin?.end();
      }),
    ),
    // xsel (Linux)
    import('node:child_process').then(({ spawn }) =>
      new Promise<boolean>((resolve) => {
        const proc = spawn('xsel', ['--clipboard', '--input'], {
          stdio: ['pipe', 'ignore', 'ignore'],
        });
        const timer = setTimeout(() => {
          try { proc.kill(); } catch { /* ignore */ }
          resolve(false);
        }, 1000);
        proc.on('error', () => { clearTimeout(timer); resolve(false); });
        proc.on('exit', (code) => {
          clearTimeout(timer);
          resolve(code === 0);
        });
        proc.stdin?.write(text);
        proc.stdin?.end();
      }),
    ),
    // pbcopy (macOS)
    import('node:child_process').then(({ spawn }) =>
      new Promise<boolean>((resolve) => {
        const proc = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
        const timer = setTimeout(() => {
          try { proc.kill(); } catch { /* ignore */ }
          resolve(false);
        }, 1000);
        proc.on('error', () => { clearTimeout(timer); resolve(false); });
        proc.on('exit', (code) => {
          clearTimeout(timer);
          resolve(code === 0);
        });
        proc.stdin?.write(text);
        proc.stdin?.end();
      }),
    ),
    // clip.exe (Windows)
    import('node:child_process').then(({ spawn }) =>
      new Promise<boolean>((resolve) => {
        const proc = spawn('clip', [], { stdio: ['pipe', 'ignore', 'ignore'] });
        const timer = setTimeout(() => {
          try { proc.kill(); } catch { /* ignore */ }
          resolve(false);
        }, 1000);
        proc.on('error', () => { clearTimeout(timer); resolve(false); });
        proc.on('exit', (code) => {
          clearTimeout(timer);
          resolve(code === 0);
        });
        proc.stdin?.write(text);
        proc.stdin?.end();
      }),
    ),
  ];

  // Race all attempts against a global timeout so we never hang
  const results = await Promise.race([
    Promise.allSettled(attempts),
    new Promise<never[]>((resolve) => setTimeout(() => resolve([]), 2000)),
  ]);

  return results.some((r) => r?.status === 'fulfilled' && r.value === true);
}

function fallbackCopy(_text: string): void {
  // Last resort: nothing we can do programmatically. The token is already
  // displayed in the terminal for manual copying.
}

// ── Origin validation ──────────────────────────────────────────────────────

/** Allowed origins: the Chrome extension (any ID) and localhost. */
function isAllowedOrigin(origin: string | null | undefined, host: string, port: number): boolean {
  if (!origin) return false;
  if (origin === `http://${host}:${port}`) return true;
  if (origin.startsWith('chrome-extension://')) {
    const id = origin.slice('chrome-extension://'.length).split('/')[0] ?? '';
    return /^[a-p]{32}$/.test(id);
  }
  return false;
}

// ── Pending request registry ───────────────────────────────────────────────

interface PendingRequest {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  createdAt: number;
  type: string;
  data: Record<string, unknown>;
}

interface Agent1State {
  AUTH_TOKEN: string;
  TOKEN_HASH: string;
  pendingRequests: Map<string, PendingRequest>;
  extensionInbox: Map<string, { type: string; data: Record<string, unknown> }>;
  extensionConnected: boolean;
  extensionLastSeen: number;
  conversationHistory: string[];
}

function createState(authToken: string): Agent1State {
  const tokenHash = createHash('sha256').update(authToken).digest('hex');
  return {
    AUTH_TOKEN: authToken,
    TOKEN_HASH: tokenHash,
    pendingRequests: new Map(),
    extensionInbox: new Map(),
    extensionConnected: false,
    extensionLastSeen: 0,
    conversationHistory: [],
  };
}

function authenticate(req: IncomingMessage, state: Agent1State): boolean {
  const header = req.headers['authorization'];
  if (header && header.startsWith('Bearer ')) {
    const given = createHash('sha256').update(header.slice(7).trim()).digest('hex');
    const a = Buffer.from(given, 'hex');
    const b = Buffer.from(state.TOKEN_HASH, 'hex');
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}

function sendToExtension(
  state: Agent1State,
  type: string,
  data: Record<string, unknown> = {},
  timeout = 120_000,
): Promise<unknown> {
  const requestId = `req-${randomUUID()}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (state.pendingRequests.has(requestId)) {
        state.pendingRequests.delete(requestId);
        state.extensionInbox.delete(requestId);
        reject(new Error(`Request ${requestId} (${type}) timed out after ${timeout}ms`));
      }
    }, timeout);
    state.pendingRequests.set(requestId, {
      resolve,
      reject,
      timer,
      createdAt: Date.now(),
      type,
      data: { ...data, requestId, type },
    });
    state.extensionInbox.set(requestId, { type, data: { ...data, requestId, type } });
  });
}

function resolveRequest(state: Agent1State, requestId: string, data: unknown): boolean {
  const pending = state.pendingRequests.get(requestId);
  if (pending) {
    clearTimeout(pending.timer);
    state.pendingRequests.delete(requestId);
    pending.resolve(data);
    return true;
  }
  return false;
}

function rejectRequest(state: Agent1State, requestId: string, error: Error): boolean {
  const pending = state.pendingRequests.get(requestId);
  if (pending) {
    clearTimeout(pending.timer);
    state.pendingRequests.delete(requestId);
    pending.reject(error);
    return true;
  }
  return false;
}

function cleanupAllRequests(state: Agent1State, reason: string): void {
  for (const [, pending] of state.pendingRequests) {
    clearTimeout(pending.timer);
    pending.reject(new Error(reason));
  }
  state.pendingRequests.clear();
  state.extensionInbox.clear();
}

// ── HTTP server ───────────────────────────────────────────────────────────

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  authRequired: boolean,
  origin: string | null,
  host: string,
  port: number,
): void {
  let allowOrigin = 'null';
  if (origin && isAllowedOrigin(origin, host, port)) {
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

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk: Buffer) => (data += chunk));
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

// ── Agent 1 reasoning loop ─────────────────────────────────────────────────

interface AiDecision {
  action: string;
  url?: string;
  selector?: string;
  value?: unknown;
  reasoning?: string;
  summary?: string;
  verified?: boolean;
  direction?: string;
  amount?: number;
  ms?: number;
  format?: string;
}

function parseAiDecision(text: string): AiDecision {
  const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i) || text.match(/(\{[\s\S]*\})/);
  const raw = jsonMatch?.[1] ? jsonMatch[1].trim() : text.trim();

  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const action = obj['action'] as string;

    if (action === 'done') {
      return { action: 'done', summary: (obj['summary'] as string) || '', verified: obj['verified'] === true };
    }
    if (action === 'needsHelp') {
      return { action: 'needsHelp', reasoning: (obj['reason'] as string) || 'AI requested help' };
    }
    if (action === 'navigate') {
      if (!obj['url']) return { action: 'needsHelp', reasoning: 'navigate action missing url' };
      return { action: 'navigate', url: obj['url'] as string, reasoning: (obj['reasoning'] as string) || '' };
    }
    if (action === 'click') {
      if (!obj['selector']) return { action: 'needsHelp', reasoning: 'click action missing selector' };
      return { action: 'click', selector: obj['selector'] as string, reasoning: (obj['reasoning'] as string) || '' };
    }
    if (action === 'fill') {
      if (!obj['selector'] || obj['value'] == null) return { action: 'needsHelp', reasoning: 'fill action missing selector or value' };
      return { action: 'fill', selector: obj['selector'] as string, value: obj['value'], reasoning: (obj['reasoning'] as string) || '' };
    }
    if (action === 'inspect') {
      return { action: 'inspect', reasoning: (obj['reasoning'] as string) || '' };
    }
    if (action === 'scroll') {
      return { action: 'scroll', direction: (obj['direction'] as string) || 'down', amount: (obj['amount'] as number) || 500, reasoning: (obj['reasoning'] as string) || '' };
    }
    if (action === 'wait') {
      return { action: 'wait', ms: (obj['ms'] as number) || 2000, reasoning: (obj['reasoning'] as string) || '' };
    }
    if (action === 'extract') {
      return { action: 'extract', format: (obj['format'] as string) || 'text', reasoning: (obj['reasoning'] as string) || '' };
    }

    return { action: 'needsHelp', reasoning: `Unknown action: ${action}` };
  } catch {
    return {
      action: 'needsHelp',
      reasoning: `AI returned non-JSON response (not a valid action). Retry with a valid JSON decision. Raw response (first 200 chars): ${text.slice(0, 200)}`,
    };
  }
}

function buildSystemPrompt(step: number, maxSteps: number, fullAccess: boolean): string {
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
    ? 'You have FULL ACCESS. You can navigate to any URL without restrictions. No approval is needed for any action.'
    : 'Navigate only to URLs relevant to the task.';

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

async function askAi(
  state: Agent1State,
  message: string,
  stepNumber: number,
  responseTimeoutMs: number,
  log: (line: string) => void,
): Promise<string> {
  const conversationContext = state.conversationHistory.length > 0
    ? `\n\nConversation so far:\n${state.conversationHistory.map((h, i) => `${i + 1}. ${h}`).join('\n')}`
    : '';

  const prompt = `${message}${conversationContext}`;

  log(`\n→ [Step ${stepNumber}] Sending to AI (${prompt.length} chars, ${state.conversationHistory.length} prior turns)...`);

  const result = (await sendToExtension(state, 'submit_prompt', {
    text: prompt,
    timeout: responseTimeoutMs,
  }, responseTimeoutMs)) as { text?: string } | null;

  const responseText = result?.text || '';
  if (!responseText || responseText.trim().length === 0) {
    throw new Error('AI returned an empty response');
  }

  log(`← AI response received (${responseText.length} chars)`);

  state.conversationHistory.push(`User: ${message.slice(0, 200)}`);
  state.conversationHistory.push(`AI: ${responseText.slice(0, 500)}`);

  return responseText;
}

async function executeBrowserAction(
  state: Agent1State,
  decision: AiDecision,
  log: (line: string) => void,
): Promise<string> {
  const { action } = decision;

  switch (action) {
    case 'navigate': {
      log(`  → Navigating to: ${decision.url}`);
      const result = (await sendToExtension(state, 'execute_action', {
        action: 'navigate',
        args: { url: decision.url },
      })) as { ok?: boolean; error?: string } | null;
      if (result?.ok) {
        await sendToExtension(state, 'execute_action', {
          action: 'wait_for_ready',
          args: { timeout: 15000 },
        }).catch(() => undefined);
        const pageInfo = (await sendToExtension(state, 'execute_action', {
          action: 'get_page_info',
          args: {},
        })) as { title?: string; url?: string } | null;
        const observation = `Navigation to ${decision.url} complete. Page title: "${pageInfo?.title || 'unknown'}". URL: ${pageInfo?.url || 'unknown'}.`;
        log(`  ✓ ${observation}`);
        return observation;
      }
      return `Navigation to ${decision.url} failed: ${result?.error || 'unknown error'}`;
    }

    case 'click': {
      log(`  → Clicking: ${decision.selector}`);
      const result = (await sendToExtension(state, 'execute_action', {
        action: 'click',
        args: { selector: decision.selector },
      })) as { ok?: boolean; error?: string } | null;
      if (result?.ok) {
        return `Clicked element "${decision.selector}" successfully.`;
      }
      return `Click on "${decision.selector}" failed: ${result?.error || 'element not found'}`;
    }

    case 'fill': {
      log(`  → Filling: ${decision.selector} = "${String(decision.value).slice(0, 50)}"`);
      const result = (await sendToExtension(state, 'execute_action', {
        action: 'fill',
        args: { selector: decision.selector, value: decision.value },
      })) as { ok?: boolean; error?: string } | null;
      if (result?.ok) {
        return `Filled "${decision.selector}" with "${String(decision.value).slice(0, 50)}" successfully.`;
      }
      return `Fill on "${decision.selector}" failed: ${result?.error || 'element not found'}`;
    }

    case 'inspect': {
      log('  → Inspecting current page...');
      const result = (await sendToExtension(state, 'execute_action', {
        action: 'get_page_info',
        args: {},
      })) as { url?: string; title?: string } | null;
      const extractResult = (await sendToExtension(state, 'execute_action', {
        action: 'extract_text',
        args: {},
      })) as { text?: string } | null;
      const text = extractResult?.text || '';
      const observation = `Page inspection: URL=${result?.url || 'unknown'}, title="${result?.title || 'unknown'}". Page text (${text.length} chars): ${text.slice(0, 500)}`;
      log(`  ✓ ${observation.slice(0, 100)}...`);
      return observation;
    }

    case 'extract': {
      log(`  → Extracting content (${decision.format})...`);
      const result = (await sendToExtension(state, 'execute_action', {
        action: decision.format === 'markdown' ? 'extract_markdown' : 'extract_text',
        args: {},
      })) as { text?: string; markdown?: string } | null;
      const content = result?.text || result?.markdown || '';
      return `Extracted content (${content.length} chars): ${content.slice(0, 500)}`;
    }

    case 'scroll': {
      log(`  → Scrolling ${decision.direction} by ${decision.amount}`);
      const result = (await sendToExtension(state, 'execute_action', {
        action: 'scroll',
        args: { direction: decision.direction, amount: decision.amount },
      })) as { ok?: boolean; error?: string } | null;
      return result?.ok ? `Scrolled ${decision.direction} by ${decision.amount}.` : `Scroll failed: ${result?.error || 'unknown'}`;
    }

    case 'wait': {
      log(`  → Waiting ${decision.ms}ms...`);
      await sendToExtension(state, 'execute_action', {
        action: 'wait',
        args: { ms: decision.ms },
      }).catch(() => undefined);
      return `Waited ${decision.ms}ms.`;
    }

    default:
      return `Unknown browser action: ${action}`;
  }
}

/**
 * Runs one full Agent 1 task: ask AI → parse decision → execute → observe →
 * feed back → repeat until done/needsHelp/maxSteps.
 */
async function runAgentTask(
  state: Agent1State,
  goal: string,
  options: Required<Pick<Agent1TerminalOptions, 'maxSteps' | 'stepTimeoutMs' | 'responseTimeoutMs' | 'fullAccess'>>,
  log: (line: string) => void,
): Promise<Agent1TaskResult> {
  const { maxSteps, stepTimeoutMs, responseTimeoutMs, fullAccess } = options;

  log(`\n╔═══════════════════════════════════════════════════════════════╗`);
  log(`║  Task: ${goal.slice(0, 54).padEnd(54)}║`);
  log(`║  Max steps: ${maxSteps}  Full Access: ${fullAccess ? 'YES' : 'NO'}                  ║`);
  log(`╚═══════════════════════════════════════════════════════════════╝\n`);

  // Verify an AI chat tab is available
  log('Checking for AI chat tabs...');
  const tabsResult = (await sendToExtension(state, 'get_tabs', {}, 10_000)) as { tabs?: Array<{ provider: string }> } | null;
  const tabs = tabsResult?.tabs || [];
  if (tabs.length === 0) {
    log('\n❌ No AI chat tabs detected.');
    log('  Open ChatGPT (chatgpt.com), DeepSeek (chat.deepseek.com), Gemini (gemini.google.com),');
    log('  or Claude (claude.ai) in your Chrome browser, then try again.');
    return { status: 'failed' as const, summary: null, needsHelp: 'No AI chat tabs detected', steps: 0 };
  }
  log(`✓ Found ${tabs.length} AI chat tab(s): ${tabs.map((t) => t.provider).join(', ')}\n`);

  let step = 0;
  let finalSummary: string | null = null;
  let needsHelp: string | null = null;
  let lastObservation = '';

  try {
    while (step < maxSteps) {
      step++;

      if (!state.extensionConnected) {
        log(`\n❌ Extension disconnected at step ${step}.`);
        needsHelp = 'Extension disconnected during task execution.';
        break;
      }

      const systemPrompt = buildSystemPrompt(step, maxSteps, fullAccess);
      const userMessage = step === 1
        ? `Task: ${goal}\n\nWhat is your first action? Return the JSON decision.`
        : `Continue working on the task. Here is the observation from the last action:\n\n${lastObservation}\n\nWhat is your next action? Return the JSON decision. If the task is complete, return {"action":"done","summary":"<final answer>","verified":true}.`;

      const stepPromise = (async () => {
        const aiResponse = await askAi(state, `${systemPrompt}\n\n${userMessage}`, step, responseTimeoutMs, log);
        return parseAiDecision(aiResponse);
      })();

      const stepTimeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(`Step ${step} timed out after ${stepTimeoutMs}ms`)), stepTimeoutMs);
      });

      let decision: AiDecision;
      try {
        decision = await Promise.race([stepPromise, stepTimeoutPromise]);
      } catch (stepErr) {
        log(`\n❌ ${(stepErr as Error).message}`);
        needsHelp = (stepErr as Error).message;
        break;
      }

      log(`  [Step ${step}] AI decision: ${decision.action}`);

      if (decision.action === 'done') {
        if (decision.verified !== true) {
          log(`\n⚠️  AI marked task as done but response was not verified. Requesting re-confirmation...`);
          lastObservation = 'Previous response was not valid JSON. Please return a valid JSON action decision. If the task is complete, return exactly: {"action":"done","summary":"<final answer>","verified":true}.';
          if (step >= maxSteps) {
            log(`\n✗ Maximum steps reached without verified completion.`);
            finalSummary = 'Task did not complete within maximum steps. Last AI response was unverified.';
            break;
          }
          continue;
        }
        finalSummary = decision.summary || '';
        log(`\n✓ AI marked task as done at step ${step}.`);
        break;
      }

      if (decision.action === 'needsHelp') {
        needsHelp = decision.reasoning || 'AI requested help';
        log(`\n⚠️  AI requested help: ${needsHelp}`);
        break;
      }

      log(`  [Step ${step}] Executing: ${decision.action}`);
      lastObservation = await executeBrowserAction(state, decision, log);

      if (lastObservation.includes('captcha') || lastObservation.includes('challenge') || lastObservation.includes('cloudflare')) {
        log(`\n⚠️  Potential CAPTCHA/challenge detected in observation.`);
        log('   If a verification is required, complete it manually in your Chrome tab.');
        log('   Agent 1 will continue once the page is ready.\n');
      }
    }

    if (step >= maxSteps) {
      log(`\n⚠️  Maximum steps (${maxSteps}) reached. Task may not be complete.`);
      if (!finalSummary) {
        finalSummary = `Task did not complete within ${maxSteps} steps. Review the conversation and try again.`;
      }
    }

    log(`\n╔═══════════════════════════════════════════════════════════════╗`);
    if (finalSummary) {
      log(`║  Agent 1 COMPLETED (${step} steps)                             ║`);
      log(`║  Final response:                                               ║`);
      const lines = finalSummary.split('\n');
      for (const line of lines.slice(0, 10)) {
        log(`║  ${line.slice(0, 56).padEnd(56)}║`);
      }
    } else if (needsHelp) {
      log(`║  Agent 1 NEEDS HELP (${step} steps)                             ║`);
      log(`║  ${needsHelp.slice(0, 56).padEnd(56)}║`);
    } else {
      log(`║  Agent 1 finished (${step} steps)                               ║`);
    }
    log(`╚═══════════════════════════════════════════════════════════════╝`);

    return {
      status: finalSummary ? 'completed' as const : needsHelp ? 'needs_help' as const : 'failed' as const,
      summary: finalSummary,
      needsHelp,
      steps: step,
    };
  } catch (error) {
    log(`\n❌ Agent 1 failed at step ${step}: ${(error as Error).message}`);
    return { status: 'failed' as const, summary: null, needsHelp: (error as Error).message, steps: step };
  }
}

// ── Interactive REPL ───────────────────────────────────────────────────────

/**
 * Reads a line from stdin using Node's readline module.
 * Using readline instead of raw 'data' events ensures the prompt
 * is always displayed correctly and input works in all terminal modes.
 */
function readLine(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: process.stdin.isTTY ?? false,
    });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/**
 * Interactive multi-turn loop. After the extension connects, shows a
 * `Bashirweb>` prompt. Each question is run through the Agent 1 reasoning
 * loop. The user can ask follow-up questions after each task completes.
 */
async function runInteractiveRepl(
  state: Agent1State,
  options: Required<Pick<Agent1TerminalOptions, 'maxSteps' | 'stepTimeoutMs' | 'responseTimeoutMs' | 'fullAccess'>>,
  log: (line: string) => void,
): Promise<void> {
  log('\n╔═══════════════════════════════════════════════════════════════╗');
  log(`║  BashirWeb Agent 1 — Interactive Mode                          ║`);
  log(`║  Type your task below. Type "exit" or press Ctrl+C to quit.   ║`);
  log(`╚═══════════════════════════════════════════════════════════════╝\n`);

  while (true) {
    // Check if the extension is still connected
    if (!state.extensionConnected) {
      log('\n⚠️  Extension is not connected. Type "reconnect" to wait for it, or "exit" to quit.');
    }

    const input = await readLine('\nBashirweb> ');
    const trimmed = input.trim();

    if (!trimmed) continue;
    if (trimmed === 'exit' || trimmed === 'quit' || trimmed === '/exit') {
      log('\n👋 Goodbye!');
      return;
    }
    if (trimmed === 'reconnect') {
      log('Waiting for extension to reconnect...');
      for (let i = 0; i < 60; i++) {
        if (state.extensionConnected) {
          log('✓ Extension reconnected.');
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
        if (i % 10 === 9) log(`  Waiting... (${(i + 1) * 0.5}s)`);
      }
      if (!state.extensionConnected) {
        log('❌ Extension did not reconnect within 30 seconds. Type "reconnect" again or "exit".');
      }
      continue;
    }

    // Run the task
    await runAgentTask(state, trimmed, options, log);
    log(''); // blank line after task
  }
}

// ── Main entry: startAgent1Terminal ───────────────────────────────────────

/**
 * Starts the Agent 1 Chrome Extension Bridge as a library function.
 *
 * Starts a local HTTP bridge, generates a short auth token, copies it to the
 * clipboard, waits for the extension to connect, then enters an interactive
 * `Bashirweb>` prompt. The user can ask multiple tasks in the same session.
 *
 * @example
 * ```ts
 * import { startAgent1Terminal } from 'bashirweb';
 *
 * await startAgent1Terminal({ fullAccess: true, noSandbox: true });
 * ```
 *
 * @returns A promise that resolves when the user types "exit" or the process is interrupted.
 */
export async function startAgent1Terminal(
  options: Agent1TerminalOptions = {},
): Promise<void> {
  const port = options.port ?? 8765;
  const host = options.host ?? '127.0.0.1';
  const fullAccess = options.fullAccess ?? false;
  const noSandbox = options.noSandbox ?? true;
  const maxSteps = options.maxSteps ?? 30;
  const stepTimeoutMs = options.stepTimeoutMs ?? 60_000;
  const responseTimeoutMs = options.responseTimeoutMs ?? 120_000;
  const log = (line: string) => {
    process.stdout.write(line + '\n');
    options.onLog?.(line);
  };

  // Generate a short auth token
  const AUTH_TOKEN = process.env.BASHIRWEB_TOKEN || generateShortToken(10);
  const state = createState(AUTH_TOKEN);

  // ── HTTP server ──────────────────────────────────────────────────────────

  const server = createServer(async (req, res) => {
    const reqOrigin = req.headers['origin'] || null;
    const sendJsonReq = (status: number, body: unknown, authRequired = false) =>
      sendJson(res, status, body, authRequired, reqOrigin, host, port);

    // CORS preflight
    if (req.method === 'OPTIONS') {
      const origin = req.headers['origin'];
      const allowedOrigin = isAllowedOrigin(origin, host, port) ? origin : null;
      const headers: Record<string, string> = {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        Vary: 'Origin',
      };
      if (allowedOrigin) {
        headers['Access-Control-Allow-Origin'] = allowedOrigin;
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://${host}:${port}`);

    try {
      // Health check (no auth)
      if (url.pathname === '/v1/extension/ping' && req.method === 'GET') {
        sendJsonReq(200, {
          ok: true,
          agentUrl: `http://${host}:${port}`,
          authRequired: true,
          extensionConnected: state.extensionConnected,
          fullAccess,
        });
        return;
      }

      // All other endpoints require authentication
      if (!authenticate(req, state)) {
        sendJsonReq(401, { error: 'Unauthorized: missing or invalid token' });
        return;
      }

      // Extension polls to retrieve pending requests
      if (url.pathname === '/v1/extension/poll' && req.method === 'POST') {
        await readBody(req);
        state.extensionConnected = true;
        state.extensionLastSeen = Date.now();

        const requests: Array<{ requestId: string; type: string; data: Record<string, unknown> }> = [];
        for (const [requestId, reqData] of state.extensionInbox) {
          requests.push({ requestId, ...reqData });
          state.extensionInbox.delete(requestId);
        }

        sendJsonReq(200, { ok: true, extensionConnected: true, requests });
        return;
      }

      // Extension sends a response back
      if (url.pathname === '/v1/extension/respond' && req.method === 'POST') {
        const body = await readBody(req);
        state.extensionConnected = true;
        state.extensionLastSeen = Date.now();

        if (typeof body.requestId === 'string') {
          if (body.error) {
            rejectRequest(state, body.requestId, new Error(String(body.error)));
          } else {
            resolveRequest(state, body.requestId, body);
          }
        }
        sendJsonReq(200, { ok: true });
        return;
      }

      // Extension sends an event
      if (url.pathname === '/v1/extension/event' && req.method === 'POST') {
        const body = await readBody(req);
        state.extensionConnected = true;
        state.extensionLastSeen = Date.now();

        if (body.type === 'captcha_detected') {
          log(`\n⚠️  CAPTCHA/Challenge detected on tab ${(body.tabId as string) || 'unknown'}.`);
          log('   Manual verification required. Complete the challenge in your Chrome tab.');
          log('   Agent 1 will resume automatically once the page returns to normal.\n');
          if (typeof body.requestId === 'string') {
            resolveRequest(state, body.requestId, { captchaDetected: true, tabId: body.tabId });
          }
        }

        if (body.type === 'captcha_resolved') {
          log('✓ CAPTCHA/Challenge resolved. Resuming task.\n');
          if (typeof body.requestId === 'string') {
            resolveRequest(state, body.requestId, { captchaResolved: true, tabId: body.tabId });
          }
        }

        sendJsonReq(200, { ok: true });
        return;
      }

      // Internal status endpoint
      if (url.pathname === '/v1/status' && req.method === 'GET') {
        sendJsonReq(200, {
          extensionConnected: state.extensionConnected,
          extensionLastSeen: state.extensionLastSeen,
          fullAccess,
          noSandbox,
          maxSteps,
          pendingRequests: state.pendingRequests.size,
          inboxSize: state.extensionInbox.size,
        });
        return;
      }

      sendJsonReq(404, { error: 'Not found' });
    } catch (error) {
      sendJsonReq(500, { error: (error as Error).message });
    }
  });

  // ── Startup ─────────────────────────────────────────────────────────────

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  log(`\n🟢 Agent 1 service running at http://${host}:${port}`);
  log(`   Auth token: ${AUTH_TOKEN}`);
  log(`   Token copied to clipboard (if available).`);
  log(`   Full access: ${fullAccess}`);
  log(`   No-sandbox: ${noSandbox}\n`);

  // Copy token to clipboard
  // Fire-and-forget: clipboard is a convenience only.
  // Never block startup on clipboard tools.
  copyToClipboard(AUTH_TOKEN).catch(() => {});

  // Extension health check interval
  const healthInterval = setInterval(() => {
    if (state.extensionConnected && Date.now() - state.extensionLastSeen > 15_000) {
      state.extensionConnected = false;
      log('⚠️  Extension connection lost — waiting for reconnect...');
    }
  }, 5_000);

  // Wait for the extension to connect
  log('Waiting for Chrome extension to connect...');
  log(`  Load the extension from: ${join(REPO_ROOT, 'packages/chrome-extension')}`);
  log(`  Open chrome://extensions, enable Developer mode, click "Load unpacked"`);
  log(`  Then paste the auth token in the extension popup and click Connect.\n`);

  for (let i = 0; i < 60; i++) {
    if (state.extensionConnected) break;
    await new Promise((r) => setTimeout(r, 500));
    if (i % 10 === 9) log(`  Waiting... (${(i + 1) * 0.5}s)`);
  }

  if (!state.extensionConnected) {
    log('\n❌ Chrome extension did not connect within 30 seconds.');
    log('  Make sure the extension is loaded and you have pasted the correct auth token.');
    clearInterval(healthInterval);
    cleanupAllRequests(state, 'Service shutting down');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.exit(1);
  }

  log('✓ Chrome extension connected.\n');

  // Graceful shutdown
  const shutdown = (signal: string) => {
    log(`\nShutting down Agent 1 (${signal})...`);
    cleanupAllRequests(state, 'Service shutting down');
    clearInterval(healthInterval);
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Enter interactive REPL
  try {
    await runInteractiveRepl(state, { maxSteps, stepTimeoutMs, responseTimeoutMs, fullAccess }, log);
  } catch (error) {
    log(`\nFatal error: ${(error as Error).message}`);
  } finally {
    cleanupAllRequests(state, 'Service shutting down');
    clearInterval(healthInterval);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
