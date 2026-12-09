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

// ── ANSI color / style helpers ────────────────────────────────────────────
const C = {
  reset:   String.fromCharCode(27) + '[0m',
  bold:    String.fromCharCode(27) + '[1m',
  dim:     String.fromCharCode(27) + '[2m',
  red:     String.fromCharCode(27) + '[31m',
  green:   String.fromCharCode(27) + '[32m',
  yellow:  String.fromCharCode(27) + '[33m',
  blue:    String.fromCharCode(27) + '[34m',
  magenta: String.fromCharCode(27) + '[35m',
  cyan:    String.fromCharCode(27) + '[36m',
  gray:    String.fromCharCode(27) + '[90m',
  white:   String.fromCharCode(27) + '[97m',
  bgBlue:  String.fromCharCode(27) + '[44m',
  bgGreen: String.fromCharCode(27) + '[42m',
};

// ── Spinner animation (bobbing dots) ──────────────────────────────────────
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

interface Spinner {
  stop: () => void;
}

function createSpinner(label: string, log: (line: string) => void, state?: { spinnerActive: boolean; spinnerLabel: string }): Spinner {
  let frameIdx = 0;
  let currentLine: string | null = null;
  let stopped = false;
  if (state) {
    state.spinnerActive = true;
    state.spinnerLabel = label;
  }

  const render = () => {
    if (stopped) return;
    const frame = SPINNER_FRAMES[frameIdx % SPINNER_FRAMES.length];
    frameIdx++;
    currentLine = `${C.cyan}${frame}${C.reset} ${C.dim}${label}${C.reset}`;
    process.stdout.write(`\r${' '.repeat(currentLine.length)}\r`);
    process.stdout.write(currentLine);
  };

  render();
  const interval = setInterval(render, 80);

  return {
    stop: () => {
      stopped = true;
      clearInterval(interval);
      if (currentLine) {
        process.stdout.write(`\r${' '.repeat(currentLine.length)}\r`);
      }
      if (state) {
        state.spinnerActive = false;
        state.spinnerLabel = '';
      }
    },
  };
}

/** Format a decision for beautiful display — no raw JSON. */
function formatDecision(decision: { action: string; url?: string; selector?: string; value?: unknown; reasoning?: string; direction?: string; amount?: number; ms?: number; format?: string; summary?: string; x?: number; y?: number; fromX?: number; fromY?: number; toX?: number; toY?: number; query?: string; engine?: string; key?: string }, step: number, confidence: 'json' | 'text' = 'json'): string {
  const W = 62; // box width
  const lines: string[] = [];

  // Action color
  let actionColor = C.cyan;
  if (decision.action === 'done') actionColor = C.green;
  else if (decision.action === 'needsHelp') actionColor = C.yellow;
  else if (decision.action === 'solve_captcha') actionColor = C.magenta;
  else if (decision.action === 'navigate') actionColor = C.blue;
  else if (decision.action === 'move_cursor' || decision.action === 'click_cursor' || decision.action === 'drag_cursor' || decision.action === 'scroll_cursor' || decision.action === 'hover') actionColor = C.magenta;
  else if (decision.action === 'search') actionColor = C.green;
  else if (decision.action === 'press_key') actionColor = C.blue;
  else if (decision.action === 'get_links') actionColor = C.green;
  else if (decision.action === 'back' || decision.action === 'forward') actionColor = C.yellow;

  // Helper: pad a line to the box width with a right border
  const pad = (text: string) => {
    const visibleLen = text.replace(/\u001b\[[0-9;]*m/g, '').length;
    const fill = Math.max(0, W - 1 - visibleLen); // -1 for the right border
    return text + ' '.repeat(fill) + '│';
  };

  // Top border
  lines.push(`${C.gray}┌${'─'.repeat(W - 2)}┐${C.reset}`);

  // Header row: "AI DECISION · STEP N"
  const header = `${C.bold}${C.cyan} AI Decision ${C.reset}${C.gray}·${C.reset}${C.cyan}${C.bold} Step ${step}${C.reset}`;
  lines.push(`${C.gray}│${C.reset} ${pad(header)}`);

  // Confidence row
  const confidenceLabel = confidence === 'json'
    ? `${C.green}✓${C.reset} ${C.gray}JSON parsed${C.reset}`
    : `${C.yellow}~${C.reset} ${C.gray}text inferred${C.reset}`;
  lines.push(`${C.gray}│${C.reset} ${pad(confidenceLabel)}`);

  // Empty separator
  lines.push(`${C.gray}│${C.reset}${' '.repeat(W - 2)}${C.gray}│${C.reset}`);

  // Action row
  const actionText = `${actionColor}${C.bold} ${decision.action} ${C.reset}`;
  lines.push(`${C.gray}│${C.reset} ${pad(actionText)}`);

  // Detail rows based on action
  const detailParts: string[] = [];
  if (decision.url) detailParts.push(`${C.gray}url: ${C.reset}${C.white}${decision.url}${C.reset}`);
  if (decision.selector) detailParts.push(`${C.gray}selector: ${C.reset}${C.white}${decision.selector}${C.reset}`);
  if (decision.value !== undefined) detailParts.push(`${C.gray}value: ${C.reset}${C.white}${String(decision.value)}${C.reset}`);
  if (decision.query) detailParts.push(`${C.gray}query: ${C.reset}${C.white}${decision.query}${C.reset}`);
  if (decision.engine) detailParts.push(`${C.gray}engine: ${C.reset}${C.white}${decision.engine}${C.reset}`);
  if (decision.key) detailParts.push(`${C.gray}key: ${C.reset}${C.white}${decision.key}${C.reset}`);
  if (decision.direction) detailParts.push(`${C.gray}direction: ${C.reset}${C.white}${decision.direction}${C.reset}`);
  if (decision.amount !== undefined) detailParts.push(`${C.gray}amount: ${C.reset}${C.white}${decision.amount}${C.reset}`);
  if (decision.x !== undefined && decision.y !== undefined) {
    detailParts.push(`${C.gray}position: ${C.reset}${C.white}(${decision.x}, ${decision.y})${C.reset}`);
  }
  if (decision.fromX !== undefined && decision.fromY !== undefined && decision.toX !== undefined && decision.toY !== undefined) {
    detailParts.push(`${C.gray}drag: ${C.reset}${C.white}(${decision.fromX},${decision.fromY}) → (${decision.toX},${decision.toY})${C.reset}`);
  }

  for (const part of detailParts) {
    lines.push(`${C.gray}│${C.reset} ${pad(part)}`);
  }

  // Reasoning row
  if (decision.reasoning) {
    const reasoning = `${C.gray}${decision.reasoning}${C.reset}`;
    // If reasoning is too long, truncate to fit the box
    const visibleLen = reasoning.replace(/\u001b\[[0-9;]*m/g, '').length;
    if (visibleLen > W - 6) {
      const truncated = reasoning.replace(/\u001b\[[0-9;]*m/g, '').slice(0, W - 9) + '…';
      lines.push(`${C.gray}│${C.reset} ${pad(`${C.gray}${truncated}${C.reset}`)}`);
    } else {
      lines.push(`${C.gray}│${C.reset} ${pad(reasoning)}`);
    }
  }

  // Bottom border
  lines.push(`${C.gray}└${'─'.repeat(W - 2)}┘${C.reset}`);

  return lines.join('\n');
}

/** Render a progress bar: [████████████░░░░░░░░] 4/30 */
function progressBar(current: number, max: number, width = 20): string {
  const filled = Math.round((current / max) * width);
  const empty = width - filled;
  const bar = '█'.repeat(filled) + '░'.repeat(empty);
  return `${C.cyan}${bar}${C.reset} ${C.white}${current}/${max}${C.reset}`;
}

/** Format an observation for clean terminal display. */
function formatObservation(obs: string): string {
  const lines = obs.split('\n');
  const result: string[] = [];
  for (const line of lines) {
    if (line.trim().length === 0) {
      result.push('');
    } else {
      result.push(`${C.gray}  ${line}${C.reset}`);
    }
  }
  return result.join('\n');
}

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
  lastCaptchaDetected: { tabId: string } | null;
  taskStartTime: number;
  actionHistory: Array<{ step: number; action: string; reasoning: string }>;
  showThinking: boolean;
  spinnerActive: boolean;
  spinnerLabel: string;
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
    lastCaptchaDetected: null,
    taskStartTime: 0,
    actionHistory: [],
    showThinking: true,
    spinnerActive: false,
    spinnerLabel: '',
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
  captchaType?: string;
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  _confidence?: 'json' | 'text';
  query?: string;
  engine?: string;
  key?: string;
  links?: Array<{ text: string; href: string }>;
}

/**
 * Sanitizes a URL string that may contain markdown link syntax,
 * trailing text, or other noise from the AI's response.
 * Extracts just the clean URL.
 */
function sanitizeUrl(raw: string): string {
  if (!raw) return '';
  let url = raw.trim();
  // Strip markdown link syntax: [text](url) -> url
  const markdownMatch = url.match(/\]\(([^)]+)\)/);
  if (markdownMatch) {
    url = markdownMatch[1] ?? url;
  } else {
    // Strip markdown link syntax: [url] -> url
    const bracketMatch = url.match(/^\[([^\]]+)\]/);
    if (bracketMatch) {
      url = bracketMatch[1] ?? url;
    }
  }
  // Strip trailing punctuation and quotes
  url = url.replace(/[\)\],;.]+$/, '').replace(/^["']|["']$/g, '');
  return url.trim();
}

/**
 * Sanitizes reasoning text by stripping markdown link syntax
 * and cleaning up the string.
 */
function sanitizeReasoning(raw: string): string {
  if (!raw) return '';
  let text = raw.trim();
  // Remove markdown links: [text](url) -> text
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  // Remove leftover brackets
  text = text.replace(/[\[\]]/g, '');
  return text.trim();
}

/**
 * Infers an action from plain-text AI responses when JSON parsing fails.
 * Understands natural language: "navigate to https://...", "click the button",
 * "I'm done, the task is complete", etc.
 */
function inferActionFromText(text: string, agentLabel: string): AiDecision {
  const lower = text.toLowerCase();

  // ── Done: AI says task is complete ──
  if (/(task is complete|task complete|all done|finished|completed|final answer|here is (the|my) (answer|summary|result))/i.test(lower)) {
    // Extract summary from the text
    const summaryMatch = text.match(/(?:summary|answer|result)[:\s]*(.{10,500})/i);
    const summary = summaryMatch?.[1]?.trim() || text.slice(0, 200).trim();
    return { action: 'done', summary, verified: true, _confidence: 'text' };
  }

  // ── Needs help: AI says it cannot continue ──
  if (/(cannot|can't|unable to|need help|stuck|don't know|do not know|no idea)/i.test(lower)) {
    return { action: 'needsHelp', reasoning: text.slice(0, 200).trim(), _confidence: 'text' };
  }

  // ── Navigate: extract URL from text ──
  const urlMatch = text.match(/https?:\/\/[^\s"'<>\]\)]+/i);
  if (urlMatch && (/(navigate|go to|goto|open|visit|load|browse)/i.test(lower) || urlMatch)) {
    const cleanUrl = sanitizeUrl(urlMatch[0]);
    if (cleanUrl) {
      return { action: 'navigate', url: cleanUrl, reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
    }
  }

  // ── Fill: extract selector and value from text ──
  const fillMatch = text.match(/(?:fill|type|enter)\s+(?:the\s+)?(?:input|field|box|text\s+box)?\s*[`"']?([\w#.\[\]-]+)[`"']?\s*(?:with|=|:)\s*[`"']([^`"']{1,200})[`"']?/i);
  if (fillMatch && fillMatch[1] && fillMatch[2]) {
    return { action: 'fill', selector: sanitizeReasoning(fillMatch[1]), value: fillMatch[2], reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Click: extract selector/text from text ──
  const clickMatch = text.match(/(?:click|tap|press)\s+(?:on\s+)?(?:the\s+)?(?:button|link|element|checkbox|input)?\s*[`"']?([\w#.\[\]-]+)[`"']?/i);
  if (clickMatch && clickMatch[1]) {
    return { action: 'click', selector: sanitizeReasoning(clickMatch[1]), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Scroll ──
  if (/(scroll|scroll down|scroll up)/i.test(lower)) {
    const direction = /scroll up/i.test(lower) ? 'up' : 'down';
    return { action: 'scroll', direction, amount: 500, reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Wait ──
  const waitMatch = text.match(/(?:wait|wait for)\s+(?:about\s+|for\s+)?(\d+)\s*(ms|seconds|secs|s)?/i);
  if (waitMatch) {
    let ms = parseInt(waitMatch[1] ?? '1000', 10);
    if (waitMatch[2] && /s/i.test(waitMatch[2])) ms *= 1000;
    return { action: 'wait', ms: Math.min(Math.max(ms, 100), 30000), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Extract ──
  if (/(extract|get the content|read the page|scrape)/i.test(lower)) {
    const format = /markdown/i.test(lower) ? 'markdown' : 'text';
    return { action: 'extract', format, reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Inspect ──
  if (/(inspect|check the page|look at|examine|analyze the page|get page info)/i.test(lower)) {
    return { action: 'inspect', reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Solve CAPTCHA ──
  if (/(captcha|challenge|verification)/i.test(lower)) {
    return { action: 'solve_captcha', reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Cursor actions: extract coordinates from text ──
  const coordMatch = text.match(/(?:at\s+)?(\d{1,4})\s*[,x]\s*(\d{1,4})/i);
  if (coordMatch) {
    const x = parseInt(coordMatch[1] ?? '0', 10);
    const y = parseInt(coordMatch[2] ?? '0', 10);

    // Click at coordinates
    if (/(click|tap|press|select)/i.test(lower)) {
      return { action: 'click_cursor', x, y, reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
    }

    // Move cursor to coordinates
    if (/(move|hover|position|put|go to)/i.test(lower)) {
      return { action: 'move_cursor', x, y, reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
    }

    // Scroll at coordinates
    if (/(scroll|wheel)/i.test(lower)) {
      const direction = /up/i.test(lower) ? 'up' : 'down';
      return { action: 'scroll_cursor', x, y, direction, amount: 300, reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
    }
  }

  // ── Drag cursor ──
  const dragMatch = text.match(/(?:drag|swipe|slide)\s+(?:from\s+)?(\d{1,4})\s*[,x]\s*(\d{1,4})\s*(?:to|→|->)\s*(\d{1,4})\s*[,x]\s*(\d{1,4})/i);
  if (dragMatch) {
    return { action: 'drag_cursor', fromX: parseInt(dragMatch[1] ?? '0', 10), fromY: parseInt(dragMatch[2] ?? '0', 10), toX: parseInt(dragMatch[3] ?? '0', 10), toY: parseInt(dragMatch[4] ?? '0', 10), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Search: extract search query ──
  const searchMatch = text.match(/(?:search|google|bing|duckduckgo)\s+(?:for|on|using)?\s*[`"']?([^`"']{3,100})[`"']?/i);
  if (searchMatch && searchMatch[1]) {
    const engineMatch = text.match(/(?:on|using|with)\s+(google|bing|duckduckgo)/i);
    const engine = engineMatch?.[1]?.toLowerCase() || 'google';
    return { action: 'search', query: searchMatch[1].trim(), engine, reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Press key ──
  const keyMatch = text.match(/(?:press|type|hit)\s+(?:the\s+)?(?:key\s+)?[`"']?(enter|escape|tab|space|backspace|arrowup|arrowdown|arrowleft|arrowright)[`"']?/i);
  if (keyMatch && keyMatch[1]) {
    return { action: 'press_key', key: keyMatch[1].toLowerCase(), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Hover ──
  const hoverMatch = text.match(/(?:hover|move\s+to|point\s+to)\s+(?:at\s+)?(\d{1,4})\s*[,x]\s*(\d{1,4})/i);
  if (hoverMatch) {
    return { action: 'hover', x: parseInt(hoverMatch[1] ?? '0', 10), y: parseInt(hoverMatch[2] ?? '0', 10), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Get links ──
  if (/(list links|get links|show links|all links|available links)/i.test(lower)) {
    return { action: 'get_links', reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Back ──
  if (/^(go back|back|navigate back|previous page)/i.test(lower)) {
    return { action: 'back', reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Forward ──
  if (/^(go forward|forward|navigate forward|next page)/i.test(lower)) {
    return { action: 'forward', reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── If nothing matched, return the text as reasoning for inspect ──
  // This way the agent still makes progress — it will inspect the page
  // and the AI will see the observation and give a better response next turn.
  return { action: 'inspect', reasoning: `AI returned non-JSON text. Inferring inspect action from response: "${text.slice(0, 150).trim()}"` };
}

function parseAiDecision(text: string): AiDecision {
  // Step 1: Try to extract and parse JSON (handles code blocks, raw JSON, etc.)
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
      const cleanUrl = sanitizeUrl(obj['url'] as string);
      if (!cleanUrl) return { action: 'needsHelp', reasoning: 'navigate action missing url (after sanitization)' };
      return { action: 'navigate', url: cleanUrl, reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'click') {
      if (!obj['selector']) return { action: 'needsHelp', reasoning: 'click action missing selector' };
      return { action: 'click', selector: sanitizeReasoning(obj['selector'] as string), reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'fill') {
      if (!obj['selector'] || obj['value'] == null) return { action: 'needsHelp', reasoning: 'fill action missing selector or value' };
      return { action: 'fill', selector: sanitizeReasoning(obj['selector'] as string), value: obj['value'], reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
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
    if (action === 'solve_captcha') {
      return { action: 'solve_captcha', reasoning: (obj['reasoning'] as string) || 'Attempting to solve detected CAPTCHA' };
    }
    if (action === 'move_cursor') {
      return { action: 'move_cursor', x: (obj['x'] as number) || 0, y: (obj['y'] as number) || 0, reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'click_cursor') {
      return { action: 'click_cursor', x: (obj['x'] as number) || 0, y: (obj['y'] as number) || 0, reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'drag_cursor') {
      return { action: 'drag_cursor', fromX: (obj['fromX'] as number) || 0, fromY: (obj['fromY'] as number) || 0, toX: (obj['toX'] as number) || 0, toY: (obj['toY'] as number) || 0, reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'scroll_cursor') {
      return { action: 'scroll_cursor', x: (obj['x'] as number) || 0, y: (obj['y'] as number) || 0, direction: (obj['direction'] as string) || 'down', amount: (obj['amount'] as number) || 300, reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'search') {
      return { action: 'search', query: (obj['query'] as string) || '', engine: (obj['engine'] as string) || 'google', reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'hover') {
      return { action: 'hover', x: (obj['x'] as number) || 0, y: (obj['y'] as number) || 0, reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'press_key') {
      return { action: 'press_key', key: (obj['key'] as string) || 'Enter', reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'get_links') {
      return { action: 'get_links', reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'back') {
      return { action: 'back', reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }
    if (action === 'forward') {
      return { action: 'forward', reasoning: sanitizeReasoning((obj['reasoning'] as string) || '') };
    }

    return { action: 'needsHelp', reasoning: `Unknown action: ${action}` };
  } catch {
    // Step 2: JSON parsing failed — infer action from plain text
    return inferActionFromText(text, 'Agent 1');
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

Return your decision as clean JSON (preferred) OR as plain text describing what you want to do. The system understands both formats. JSON format:
${tools.join('\n')}

You may also respond in natural language, for example:
- "Navigate to https://example.com"
- "Click the login button"
- "Fill the email field with test@example.com"
- "The task is complete. Summary: I found the information."

Rules:
- Never invent actions. Only use the actions listed above.
- Always verify your actions worked by inspecting the page afterward.
- If a navigation or action fails, adapt your approach.
- If you encounter a CAPTCHA or verification page, use the solve_captcha action to attempt automatic resolution. It can click reCAPTCHA/hCaptcha/Turnstile checkboxes and wait for Cloudflare auto-resolution. If it fails, return needsHelp with a clear reason.
- When the task is fully complete, return done with a clear summary of what you accomplished.
- Preserve conversation context — remember what you've already done and observed.
- JSON is preferred for precision, but plain text is fully supported.
- You have full mouse cursor control. Use move_cursor, click_cursor, drag_cursor, hover, and scroll_cursor to interact with the page at specific coordinates.
- You can search the web using the search action. Search for terms, then click on results to navigate to pages. This lets you find and interact with any website, not just direct URLs.
- You can press keyboard keys using press_key (Enter, Escape, Tab, Space, etc.).
- When you need to interact with elements that don't have clear selectors, use cursor actions at the element's coordinates.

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

  const spinner = createSpinner(`AI is thinking…  (step ${stepNumber})`, log, state);

  try {
    const result = (await sendToExtension(state, 'submit_prompt', {
      text: prompt,
      timeout: responseTimeoutMs,
    }, responseTimeoutMs)) as { text?: string } | null;

    spinner.stop();

    const responseText = result?.text || '';
    if (!responseText || responseText.trim().length === 0) {
      throw new Error('AI returned an empty response');
    }

    log(`${C.green}✓${C.reset} ${C.green}AI responded${C.reset} ${C.gray}(${responseText.length} chars${state.conversationHistory.length > 0 ? ', ' + state.conversationHistory.length + ' prior turns' : ''})${C.reset}`);

    state.conversationHistory.push(`User: ${message.slice(0, 200)}`);
    state.conversationHistory.push(`AI: ${responseText.slice(0, 500)}`);

    return responseText;
  } catch (err) {
    spinner.stop();
    log(`${C.red}✗${C.reset} ${C.red}AI request failed:${C.reset} ${C.red}${(err as Error).message}${C.reset}`);
    throw err;
  }
}

async function executeBrowserAction(
  state: Agent1State,
  decision: AiDecision,
  log: (line: string) => void,
): Promise<string> {
  const { action } = decision;

  switch (action) {
    case 'navigate': {
      log(`${C.gray}  ${C.blue}navigate${C.reset} ${C.gray}→${C.reset} ${C.yellow}${decision.url}${C.reset}`);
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
      log(`${C.gray}  ${C.blue}click${C.reset} ${C.gray}→${C.reset} ${C.yellow}${decision.selector}${C.reset}`);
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
      log(`${C.gray}  ${C.blue}fill${C.reset} ${C.gray}→${C.reset} ${C.yellow}${decision.selector}${C.reset} ${C.gray}=${C.reset} ${C.green}${String(decision.value).slice(0, 50)}${C.reset}`);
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
      log(`${C.gray}  ${C.blue}inspect${C.reset} ${C.gray}→${C.reset} ${C.gray}current page…${C.reset}`);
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
      log(`${C.gray}  ${C.blue}extract${C.reset} ${C.gray}→${C.reset} ${C.yellow}${decision.format}${C.reset}`);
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
      log(`${C.gray}  ${C.blue}wait${C.reset} ${C.gray}→${C.reset} ${C.yellow}${decision.ms}ms${C.reset}`);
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
  state.taskStartTime = Date.now();

  const WH = 62;
  log(`\n${C.gray}┌${'─'.repeat(WH)}┐${C.reset}`);
  log(`${C.gray}│${C.reset} ${C.cyan}${C.bold}◆ Task${C.reset}  ${goal.slice(0, 48)}${' '.repeat(Math.max(0, WH - 2 - 7 - goal.slice(0, 48).length))} ${C.gray}│${C.reset}`);
  log(`${C.gray}│${C.reset} ${C.gray}Max steps:${C.reset} ${C.white}${maxSteps}${C.reset}    ${C.gray}Full Access:${C.reset} ${C.green}${fullAccess ? 'YES' : 'NO'}${C.reset}${' '.repeat(Math.max(0, WH - 2 - 48))} ${C.gray}│${C.reset}`);
  log(`${C.gray}│${C.reset} ${progressBar(0, maxSteps)}${' '.repeat(Math.max(0, WH - 2 - 23))} ${C.gray}│${C.reset}`);
  log(`${C.gray}└${'─'.repeat(WH)}┘${C.reset}\n`);

  // Verify an AI chat tab is available
  log(`${C.gray}${C.gray}▸${C.reset} ${C.gray}Checking for AI chat tabs…${C.reset}`);
  const tabsResult = (await sendToExtension(state, 'get_tabs', {}, 10_000)) as { tabs?: Array<{ provider: string }> } | null;
  const tabs = tabsResult?.tabs || [];
  if (tabs.length === 0) {
    log(`\n${C.red}✗${C.reset} ${C.red}No AI chat tabs detected.${C.reset}`);
    log(`  ${C.gray}▸ ${C.gray}Open ChatGPT, DeepSeek, Gemini, or Claude in your Chrome browser.${C.reset}`);
    log(`  ${C.gray}  ${C.gray}Then try again.${C.reset}`);
    return { status: 'failed' as const, summary: null, needsHelp: 'No AI chat tabs detected', steps: 0 };
  }
  log(`${C.green}✓${C.reset} ${C.green}Found ${tabs.length} AI chat tab(s):${C.reset} ${C.cyan}${tabs.map((t) => t.provider).join(', ')}${C.reset}\n`);

  let step = 0;
  let finalSummary: string | null = null;
  let needsHelp: string | null = null;
  let lastObservation = '';

  try {
    while (step < maxSteps) {
      step++;

      if (!state.extensionConnected) {
        log(`\n${C.red}✗${C.reset} ${C.red}Extension disconnected at step ${step}.${C.reset}`);
        needsHelp = 'Extension disconnected during task execution.';
        break;
      }

      const systemPrompt = buildSystemPrompt(step, maxSteps, fullAccess);
      const userMessage = step === 1
        ? `Task: ${goal}\n\nWhat is your first action? Return the JSON decision.`
        : `Continue working on the task. Here is the observation from the last action:\n\n${lastObservation}\n\nWhat is your next action? Return the JSON decision. If the task is complete, return {"action":"done","summary":"<final answer>","verified":true}.`;

      const stepPromise = (async () => {
        let aiResponse = await askAi(state, `${systemPrompt}\n\n${userMessage}`, step, responseTimeoutMs, log);
        let decision = parseAiDecision(aiResponse);

        // Auto-retry: if the AI returned non-JSON text that was inferred,
        // retry once with a gentle correction to get a clean JSON response.
        if (decision._confidence === 'text' && step < maxSteps) {
          log(`${C.gray}  ↺ AI returned text — retrying with correction prompt…${C.reset}`);
          const correctionPrompt = `Your previous response was plain text, not JSON. The system can understand plain text, but JSON is more precise. Please respond with ONLY a clean JSON object (no markdown, no extra text) for your next action.\n\n${userMessage}`;
          aiResponse = await askAi(state, `${systemPrompt}\n\n${correctionPrompt}`, step, responseTimeoutMs, log);
          decision = parseAiDecision(aiResponse);
        }

        return decision;
      })();

      // Step timeout must cover both AI response time and action execution.
      // Use responseTimeoutMs + stepTimeoutMs so the AI has enough time
      // to respond before the step is killed.
      const totalStepTimeout = responseTimeoutMs + stepTimeoutMs;
      const stepTimeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(`Step ${step} timed out after ${totalStepTimeout}ms`)), totalStepTimeout);
      });

      let decision: AiDecision;
      try {
        decision = await Promise.race([stepPromise, stepTimeoutPromise]);
      } catch (stepErr) {
        log(`\n${C.red}✗${C.reset} ${C.red}${(stepErr as Error).message}${C.reset}`);
        needsHelp = (stepErr as Error).message;
        break;
      }

      const confidence = decision._confidence ?? 'json';
      delete (decision as unknown as Record<string, unknown>)['_confidence'];
      state.actionHistory.push({ step, action: decision.action, reasoning: decision.reasoning || '' });
      log(`\n${formatDecision(decision, step, confidence)}`);

      // Loop detection: if the AI repeats the same action 3+ times with
      // the same reasoning, it's stuck. Break the loop and try a different
      // approach by asking the AI to reconsider.
      if (step >= 3) {
        const recentActions = state.actionHistory.slice(-3).map((a) => a.action);
        const allSame = recentActions.every((a) => a === recentActions[0]);
        if (allSame && decision.action === 'inspect') {
          log(`${C.yellow}⚠${C.reset} ${C.yellow}Loop detected:${C.reset} ${C.yellow}AI repeated '${decision.action}' 3+ times.${C.reset}`);
          log(`${C.gray}   ↺ Breaking loop — asking AI to take a different action.${C.reset}`);
          lastObservation = 'You have inspected the page multiple times with the same result. Take a DIFFERENT action — navigate somewhere, click something, scroll, or try a different approach. Do NOT inspect again. If you truly cannot find what you need, return needsHelp with a specific reason.';
          if (step >= maxSteps) {
            log(`\n${C.red}✗ Maximum steps reached in a loop.${C.reset}`);
            finalSummary = 'Task stuck in a loop — AI repeated the same action without progress.';
            break;
          }
          continue;
        }
      }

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
        log(`\n${C.green}✓${C.reset} ${C.green}AI marked task as done${C.reset} ${C.gray}(step ${step}).${C.reset}`);
        break;
      }

      if (decision.action === 'needsHelp') {
        needsHelp = decision.reasoning || 'AI requested help';
        log(`\n${C.yellow}⚠${C.reset} ${C.yellow}AI requested help:${C.reset} ${C.yellow}${needsHelp}${C.reset}`);
        break;
      }

      log(`${C.gray}  → ${C.blue}Executing${C.reset} ${C.white}${C.bold}${decision.action}${C.reset}`);
      log(`${C.gray}  ${progressBar(step, maxSteps)}${' '.repeat(Math.max(0, 62 - 2 - 23))}`);
      lastObservation = await executeBrowserAction(state, decision, log);

      // Check for explicit captcha detection from the extension.
      // Don't scan observation text for "captcha"/"challenge" words —
      // AI chat pages naturally contain these words in conversation.
      const captchaEvent = state.lastCaptchaDetected;
      if (captchaEvent) {
        state.lastCaptchaDetected = null;
        log(`\n${C.magenta}${C.bold}🔐 CAPTCHA/Challenge detected on tab ${captchaEvent.tabId}.${C.reset}`);
        log(`${C.gray}   ▸${C.reset} ${C.gray}Auto-solving via extension…${C.reset}`);

        // AUTO-SOLVE: Immediately trigger solve_captcha action
        // instead of waiting for the AI to decide to do it.
        const captchaDecision = { action: 'solve_captcha' as const, reasoning: 'Auto-triggered: CAPTCHA detected by extension' };
        const captchaResult = await executeBrowserAction(state, captchaDecision, log);
        log(`${captchaResult ? `${C.green}✓${C.reset} ${C.green}CAPTCHA solve attempt completed.${C.reset}` : `${C.red}✗${C.reset} ${C.red}CAPTCHA solve attempt failed.${C.reset}`}`);

        // Wait for the CAPTCHA to resolve (up to 15 seconds for auto-resolution)
        log(`${C.gray}   ▸${C.reset} ${C.gray}Waiting for CAPTCHA to resolve…${C.reset}`);
        await new Promise((r) => setTimeout(r, 3000));

        // Check if CAPTCHA is still present
        const checkResult = (await sendToExtension(state, 'execute_action', {
          action: 'check_captcha',
          args: {},
        })) as { captchaDetected?: boolean } | null;

        if (checkResult?.captchaDetected) {
          log(`${C.yellow}⚠${C.reset} ${C.yellow}CAPTCHA still present after auto-solve.${C.reset}`);
          log(`${C.gray}   ↺ Retrying solve in 3s…${C.reset}`);
          await new Promise((r) => setTimeout(r, 3000));
          const retryResult = await executeBrowserAction(state, captchaDecision, log);
          log(`${retryResult ? `${C.green}✓${C.reset} ${C.green}CAPTCHA retry completed.${C.reset}` : `${C.red}✗${C.reset} ${C.red}CAPTCHA retry failed.${C.reset}`}`);
          await new Promise((r) => setTimeout(r, 3000));
        } else {
          log(`${C.green}✓${C.reset} ${C.green}CAPTCHA auto-resolved.${C.reset}\n`);
        }
      }
    }

    if (step >= maxSteps) {
      log(`\n${C.yellow}⚠${C.reset} ${C.yellow}Maximum steps (${maxSteps}) reached.${C.reset} ${C.gray}Task may not be complete.${C.reset}`);
      if (!finalSummary) {
        finalSummary = `Task did not complete within ${maxSteps} steps. Review the conversation and try again.`;
      }
    }

    const elapsedSec = Math.round((Date.now() - state.taskStartTime) / 1000);
    log(`\n${C.bold}${C.bgGreen}╔═══════════════════════════════════════════════════════════════╗${C.reset}`);
    log(`${C.bold}${C.bgGreen}║${C.reset}  ${C.gray}Elapsed:${C.reset} ${C.yellow}${elapsedSec}s${C.reset}                                                 ${C.bgGreen}║${C.reset}`);
    if (finalSummary) {
      log(`${C.bold}${C.bgGreen}║${C.reset}  ${C.green}${C.bold}✓ Agent 1 COMPLETED${C.reset} ${C.gray}(${step} steps)${C.reset}                      ${C.bgGreen}║${C.reset}`);
      log(`${C.bold}${C.bgGreen}║${C.reset}  ${C.gray}Final response:${C.reset}                                       ${C.bgGreen}║${C.reset}`);
      const lines = finalSummary.split('\n');
      for (const line of lines.slice(0, 8)) {
        log(`${C.bold}${C.bgGreen}║${C.reset}  ${line.slice(0, 56).padEnd(56)}${C.bgGreen}║${C.reset}`);
      }
    } else if (needsHelp) {
      log(`${C.bold}${C.bgGreen}║${C.reset}  ${C.yellow}${C.bold}⚠ Agent 1 NEEDS HELP${C.reset} ${C.gray}(${step} steps)${C.reset}                     ${C.bgGreen}║${C.reset}`);
      log(`${C.bold}${C.bgGreen}║${C.reset}  ${needsHelp.slice(0, 56).padEnd(56)}${C.bgGreen}║${C.reset}`);
    } else {
      log(`${C.bold}${C.bgGreen}║${C.reset}  ${C.gray}Agent 1 finished${C.reset} ${C.gray}(${step} steps)${C.reset}                               ${C.bgGreen}║${C.reset}`);
    }
    // Show action history if any
    if (state.actionHistory.length > 0) {
      log(`\n${C.gray}┌${'─'.repeat(WH)}┐${C.reset}`);
      log(`${C.gray}│${C.reset} ${C.gray}Action History${C.reset} ${C.gray}(${state.actionHistory.length})${' '.repeat(Math.max(0, WH - 2 - 20))} ${C.gray}│${C.reset}`);
      log(`${C.gray}├${'─'.repeat(WH)}┤${C.reset}`);
      for (const entry of state.actionHistory.slice(-8)) {
        const reasoning = entry.reasoning.length > 45 ? entry.reasoning.slice(0, 45) + '…' : entry.reasoning;
        const line = `  ${entry.step}. ${entry.action}  ${reasoning}`;
        log(`${C.gray}│${C.reset} ${C.cyan}${entry.action.padEnd(12)}${C.reset} ${C.gray}${reasoning}${' '.repeat(Math.max(0, WH - 2 - line.length))} ${C.gray}│${C.reset}`);
      }
      log(`${C.gray}└${'─'.repeat(WH)}┘${C.reset}`);
    }

    log(`${C.bold}${C.bgGreen}╚═══════════════════════════════════════════════════════════════╝${C.reset}`);

    return {
      status: finalSummary ? 'completed' as const : needsHelp ? 'needs_help' as const : 'failed' as const,
      summary: finalSummary,
      needsHelp,
      steps: step,
    };
  } catch (error) {
    log(`\n${C.red}✗${C.reset} ${C.red}Agent 1 failed at step ${step}:${C.reset} ${C.red}${(error as Error).message}${C.reset}`);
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
  log(`\n${C.bold}${C.bgBlue}╔═══════════════════════════════════════════════════════════════╗${C.reset}`);
  log(`║  BashirWeb Agent 1 — Interactive Mode                          ║`);
  log(`║  Type your task below. Type "exit" or press Ctrl+C to quit.   ║`);
  log(`╚═══════════════════════════════════════════════════════════════╝\n`);

  while (true) {
    // Check if the extension is still connected
    if (!state.extensionConnected) {
      log(`${C.yellow}⚠ Extension is not connected.${C.reset} ${C.gray}Type "reconnect" to wait, or "exit" to quit.${C.reset}`);
    }

    const input = await readLine(`\n${C.cyan}${C.bold}❯${C.reset} `);
    const trimmed = input.trim();

    if (!trimmed) continue;
    if (trimmed === 'exit' || trimmed === 'quit' || trimmed === '/exit') {
      log(`\n${C.green}👋${C.reset} ${C.green}Goodbye! Thanks for using BashirWeb Agent 1.${C.reset}`);
      return;
    }
    if (trimmed === 'reconnect') {
      log(`${C.gray}▸${C.reset} ${C.gray}Waiting for extension to reconnect…${C.reset}`);
      for (let i = 0; i < 360; i++) {
        if (state.extensionConnected) {
          log(`${C.green}✓${C.reset} ${C.green}Extension reconnected.${C.reset}`);
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
        if (i % 20 === 19) log(`${C.gray}  Waiting... (${Math.round((i + 1) * 0.5)}s / 180s)${C.reset}`);
      }
      if (!state.extensionConnected) {
        log(`${C.red}✗${C.reset} ${C.red}Extension did not reconnect within 3 minutes.${C.reset} ${C.gray}Type "reconnect" or "exit".${C.reset}`);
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
          const captchaTabId = (body.tabId as string) || 'unknown';
          state.lastCaptchaDetected = { tabId: captchaTabId };
          log(`\n${C.magenta}${C.bold}🔐 CAPTCHA/Challenge detected on tab ${captchaTabId}.${C.reset}`);
          log(`${C.gray}   Auto-solving via extension…${C.reset}`);
          if (typeof body.requestId === 'string') {
            resolveRequest(state, body.requestId, { captchaDetected: true, tabId: body.tabId });
          }
        }

        if (body.type === 'captcha_resolved') {
          state.lastCaptchaDetected = null;
          log(`${C.green}${C.bold}✓ CAPTCHA/Challenge auto-resolved. Resuming task.${C.reset}\n`);
          if (typeof body.requestId === 'string') {
            resolveRequest(state, body.requestId, { captchaResolved: true, tabId: body.tabId });
          }
        }

        if (body.type === 'ai_thinking') {
          // Show live AI thinking text in the terminal
          const thinkingText = (body.text as string) || '';
          if (thinkingText && state.showThinking) {
            // Clear the spinner line and show the thinking text
            if (state.spinnerActive) {
              state.spinnerActive = false;
              process.stdout.write('\r' + ' '.repeat(60) + '\r');
            }
            // Show AI thinking in opencode-style: indented, with left border
            const lines = thinkingText.split('\n');
            const lastLines = lines.slice(-2);
            for (const line of lastLines) {
              const truncated = line.length > 76 ? line.slice(0, 76) + '…' : line;
              log(`${C.magenta}│${' '.repeat(2)}${truncated}${C.reset} ${C.gray}│${C.reset}`);
            }
            if (state.spinnerActive) {
              // Re-show spinner
              process.stdout.write('\r' + state.spinnerLabel + '   ');
            }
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

  // ── Branded startup banner ─────────────────────────────────────────────

  const BW = 62;
  log(`\n${C.gray}┌${'─'.repeat(BW)}┐${C.reset}`);
  log(`${C.gray}│${C.reset} ${C.cyan}${C.bold}◆ BASHIRWEB${C.reset} ${C.gray}—${C.reset} ${C.white}AGENT 1${C.reset} ${C.gray}·${C.reset} ${C.dim}Chrome Extension Bridge${C.reset}${' '.repeat(Math.max(0, BW - 2 - 50))} ${C.gray}│${C.reset}`);
  log(`${C.gray}│${C.reset} ${C.gray}Browser Automation${C.reset} ${C.gray}·${C.reset} ${C.gray}AI Agents${C.reset} ${C.gray}·${C.reset} ${C.gray}56 Features${C.reset}${' '.repeat(Math.max(0, BW - 2 - 45))} ${C.gray}│${C.reset}`);
  log(`${C.gray}└${'─'.repeat(BW)}┘${C.reset}`);
  log(`\n${C.green}${C.bold}●${C.reset} ${C.gray}Agent 1 service running${C.reset} ${C.gray}→${C.reset} ${C.cyan}http://${host}:${port}${C.reset}`);
  log(`${C.gray}  ${C.gray}Auth token:${C.reset} ${C.yellow}${AUTH_TOKEN}${C.reset}`);
  log(`${C.gray}  ${C.gray}Copy the token and paste it into the Chrome extension popup.${C.reset}`);
  log(`${C.gray}  ${C.gray}Full access:${C.reset} ${fullAccess ? C.green + 'YES' + C.reset : C.yellow + 'NO' + C.reset}    ${C.gray}No-sandbox:${C.reset} ${noSandbox ? C.green + 'YES' + C.reset : C.yellow + 'NO' + C.reset}\n`);

  // Extension health check interval
  const healthInterval = setInterval(() => {
    if (state.extensionConnected && Date.now() - state.extensionLastSeen > 15_000) {
      state.extensionConnected = false;
      log(`${C.yellow}⚠${C.reset} ${C.yellow}Extension connection lost${C.reset} ${C.gray}— type "reconnect" or "exit".${C.reset}`);
    }
  }, 5_000);

  // Wait for the extension to connect
  log(`${C.gray}⏳${C.reset} ${C.gray}Waiting for Chrome extension to connect…${C.reset}`);
  log(`   ${C.gray}📂 Load from:${C.reset} ${C.yellow}${join(REPO_ROOT, 'packages/chrome-extension')}${C.reset}`);
  log(`   ${C.gray}▸ ${C.gray}chrome://extensions → Developer mode → Load unpacked${C.reset}`);
  log(`   ${C.gray}▸ ${C.gray}Paste the auth token in the popup → Connect${C.reset}\n`);

  for (let i = 0; i < 360; i++) {
    if (state.extensionConnected) break;
    await new Promise((r) => setTimeout(r, 500));
    if (i % 20 === 19) log(`  ${C.gray}Waiting... (${Math.round((i + 1) * 0.5)}s / 180s)${C.reset}`);
  }

  if (!state.extensionConnected) {
    log(`\n${C.red}${C.bold}✗ Chrome extension did not connect within 3 minutes.${C.reset}`);
    log(`  ${C.gray}▸ ${C.gray}Check that the extension is loaded and the token is correct.${C.reset}`);
    log(`  ${C.gray}  ${C.gray}Tip: Check the extension popup for status.${C.reset}`);
    clearInterval(healthInterval);
    cleanupAllRequests(state, 'Service shutting down');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.exit(1);
  }

  log(`${C.green}${C.bold}✓${C.reset} ${C.green}Chrome extension connected${C.reset} ${C.gray}— ready to go.${C.reset}\n`);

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
