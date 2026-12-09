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

// ── ANSI color / style helpers (OpenCode-inspired palette) ──────────────
// True-color ANSI codes matching the OpenCode design system:
//   #A78BFA electric purple, #38BDF8 cyan, #22C55E emerald,
//   #F59E0B amber, #F87171 coral red, #F4F4F5 primary text,
//   #A1A1AA secondary, #71717A muted, #292930 borders
const C = {
  reset:   String.fromCharCode(27) + '[0m',
  bold:    String.fromCharCode(27) + '[1m',
  dim:     String.fromCharCode(27) + '[2m',
  // OpenCode palette (true-color)
  purple:  String.fromCharCode(27) + '[38;2;167;139;250m',  // #A78BFA
  cyan:    String.fromCharCode(27) + '[38;2;56;189;248m',   // #38BDF8
  green:   String.fromCharCode(27) + '[38;2;34;197;94m',    // #22C55E
  amber:   String.fromCharCode(27) + '[38;2;245;158;11m',    // #F59E0B
  red:     String.fromCharCode(27) + '[38;2;248;113;113m',   // #F87171
  primary: String.fromCharCode(27) + '[38;2;244;244;245m',   // #F4F4F5
  secondary:String.fromCharCode(27) + '[38;2;161;161;170m',  // #A1A1AA
  muted:   String.fromCharCode(27) + '[38;2;113;113;122m',   // #71717A
  border:  String.fromCharCode(27) + '[38;2;41;41;48m',      // #292930
  // Convenience aliases (kept for backward compat)
  blue:    String.fromCharCode(27) + '[38;2;56;189;248m',
  magenta: String.fromCharCode(27) + '[38;2;167;139;250m',
  gray:    String.fromCharCode(27) + '[38;2;113;113;122m',
  yellow:  String.fromCharCode(27) + '[38;2;245;158;11m',
  white:   String.fromCharCode(27) + '[38;2;244;244;245m',
};

// OpenCode-style panel background (subtle, matches #151519)
const BG_PANEL = String.fromCharCode(27) + '[48;2;21;21;25m';
const BG_ELEVATED = String.fromCharCode(27) + '[48;2;28;28;34m';
const BG_RESET = String.fromCharCode(27) + '[49m';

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
    currentLine = `${C.purple}${frame}${C.reset} ${C.secondary}${label}${C.reset}`;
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
  const lines: string[] = [];

  // Action with OpenCode-style color
  let actionText = decision.action;
  if (decision.action === 'done') actionText = `${C.green}${decision.action}${C.reset}`;
  else if (decision.action === 'needsHelp') actionText = `${C.amber}${decision.action}${C.reset}`;
  else if (decision.action === 'solve_captcha') actionText = `${C.purple}${decision.action}${C.reset}`;
  else if (decision.action === 'navigate' || decision.action === 'click' || decision.action === 'fill') actionText = `${C.cyan}${decision.action}${C.reset}`;
  else if (decision.action === 'move_cursor' || decision.action === 'click_cursor' || decision.action === 'drag_cursor' || decision.action === 'scroll_cursor' || decision.action === 'hover') actionText = `${C.purple}${decision.action}${C.reset}`;
  else if (decision.action === 'search' || decision.action === 'get_links') actionText = `${C.green}${decision.action}${C.reset}`;
  else actionText = `${C.cyan}${decision.action}${C.reset}`;

  lines.push(`${C.secondary}${step}${C.reset} ${C.muted}›${C.reset} ${actionText}`);

  // Details
  const details: string[] = [];
  if (decision.url) details.push(`${C.muted}url:${C.reset} ${C.secondary}${decision.url}${C.reset}`);
  if (decision.selector) details.push(`${C.muted}selector:${C.reset} ${C.secondary}${decision.selector}${C.reset}`);
  if (decision.value !== undefined) details.push(`${C.muted}value:${C.reset} ${C.secondary}${String(decision.value)}${C.reset}`);
  if (decision.query) details.push(`${C.muted}query:${C.reset} ${C.secondary}${decision.query}${C.reset}`);
  if (decision.engine) details.push(`${C.muted}engine:${C.reset} ${C.secondary}${decision.engine}${C.reset}`);
  if (decision.key) details.push(`${C.muted}key:${C.reset} ${C.secondary}${decision.key}${C.reset}`);
  if (decision.direction) details.push(`${C.muted}direction:${C.reset} ${C.secondary}${decision.direction}${C.reset}`);
  if (decision.amount !== undefined) details.push(`${C.muted}amount:${C.reset} ${C.secondary}${decision.amount}${C.reset}`);
  if (decision.x !== undefined && decision.y !== undefined) details.push(`${C.muted}pos:${C.reset} ${C.secondary}(${decision.x}, ${decision.y})${C.reset}`);
  if (decision.fromX !== undefined && decision.fromY !== undefined && decision.toX !== undefined && decision.toY !== undefined) {
    details.push(`${C.muted}drag:${C.reset} ${C.secondary}(${decision.fromX},${decision.fromY})→(${decision.toX},${decision.toY})${C.reset}`);
  }
  if (details.length > 0) {
    lines.push(`  ${details.join('  ')}`);
  }

  // Reasoning
  if (decision.reasoning) {
    lines.push(`  ${C.muted}${decision.reasoning}${C.reset}`);
  }

  return lines.join('\n');
}

/** Render an OpenCode-style progress bar: [████████████░░░░░░░░] 4/30 */
function progressBar(current: number, max: number, width = 20): string {
  const filled = Math.round((current / max) * width);
  const empty = width - filled;
  const bar = `${C.green}${'█'.repeat(filled)}${C.reset}${C.muted}${'░'.repeat(empty)}${C.reset}`;
  return `${bar} ${C.secondary}${current}/${max}${C.reset}`;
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

  // OpenCode-style task display: user message bubble + metadata bar
  log(`\n${BG_PANEL}${C.reset} ${C.primary}${C.bold}${goal}${C.reset} ${BG_RESET}`);
  log(`${C.muted}steps ${maxSteps}${C.reset} ${C.muted}·${C.reset} ${C.muted}access ${fullAccess ? 'full' : 'restricted'}${C.reset} ${C.muted}·${C.reset} ${progressBar(0, maxSteps)}`);
  log('');

  // Verify an AI chat tab is available
  log(`${C.muted}Checking AI tabs…${C.reset}`);
  const tabsResult = (await sendToExtension(state, 'get_tabs', {}, 10_000)) as { tabs?: Array<{ provider: string }> } | null;
  const tabs = tabsResult?.tabs || [];
  if (tabs.length === 0) {
    log(`\n${C.red}✗${C.reset} ${C.red}No AI tabs detected.${C.reset}`);
    log(`  ${C.muted}Open ChatGPT, DeepSeek, Gemini, or Claude in Chrome.${C.reset}`);
    return { status: 'failed' as const, summary: null, needsHelp: 'No AI chat tabs detected', steps: 0 };
  }
  log(`${C.green}Found ${tabs.length} AI tab(s):${C.reset} ${C.cyan}${tabs.map((t) => t.provider).join(', ')}${C.reset}`);
  log('');

  let step = 0;
  let finalSummary: string | null = null;
  let needsHelp: string | null = null;
  let lastObservation = '';

  try {
    while (step < maxSteps) {
      step++;

      if (!state.extensionConnected) {
        log(`\n${C.red}✗${C.reset} ${C.red}Extension disconnected${C.reset} ${C.muted}at step ${step}.${C.reset}`);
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
          log(`${C.muted}  AI returned text — retrying with correction…${C.reset}`);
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
        log(`\n${C.red}✗ ${(stepErr as Error).message}${C.reset}`);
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
          log(`${C.amber}⚠${C.reset} ${C.amber}Loop detected${C.reset} ${C.muted}— AI repeated '${decision.action}' 3+ times.`);
          log(`${C.muted}   Asking AI to take a different action.${C.reset}`);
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
        log(`\n${C.green}✓${C.reset} ${C.green}Task complete${C.reset} ${C.muted}(step ${step}).${C.reset}`);
        break;
      }

      if (decision.action === 'needsHelp') {
        needsHelp = decision.reasoning || 'AI requested help';
        log(`\n${C.amber}⚠${C.reset} ${C.amber}Needs help:${C.reset} ${needsHelp}`);
        break;
      }

      log(`${C.muted}  →${C.reset} ${C.cyan}${decision.action}${C.reset} ${C.muted}${progressBar(step, maxSteps)}`);
      lastObservation = await executeBrowserAction(state, decision, log);
      log('');

      // Check for explicit captcha detection from the extension.
      // Don't scan observation text for "captcha"/"challenge" words —
      // AI chat pages naturally contain these words in conversation.
      const captchaEvent = state.lastCaptchaDetected;
      if (captchaEvent) {
        state.lastCaptchaDetected = null;
        log(`\n${C.yellow}⚠ CAPTCHA detected on tab ${captchaEvent.tabId}. Auto-solving…${C.reset}`);

        const captchaDecision = { action: 'solve_captcha' as const, reasoning: 'Auto-triggered: CAPTCHA detected by extension' };
        const captchaResult = await executeBrowserAction(state, captchaDecision, log);
        log(captchaResult ? `${C.green}✓${C.reset} ${C.green}CAPTCHA solve attempt completed.${C.reset}` : `${C.red}✗${C.reset} ${C.red}CAPTCHA solve failed.${C.reset}`);

        await new Promise((r) => setTimeout(r, 3000));

        const checkResult = (await sendToExtension(state, 'execute_action', {
          action: 'check_captcha',
          args: {},
        })) as { captchaDetected?: boolean } | null;

        if (checkResult?.captchaDetected) {
          log(`${C.amber}⚠${C.reset} ${C.amber}CAPTCHA still present${C.reset} ${C.muted}— retrying…${C.reset}`);
          await new Promise((r) => setTimeout(r, 3000));
          const retryResult = await executeBrowserAction(state, captchaDecision, log);
          log(retryResult ? `${C.green}✓ CAPTCHA retry completed.${C.reset}` : `${C.red}✗ CAPTCHA retry failed.${C.reset}`);
          await new Promise((r) => setTimeout(r, 3000));
        } else {
          log(`${C.green}✓${C.reset} ${C.green}CAPTCHA resolved.${C.reset}`);
          log('');
        }
      }
    }

    if (step >= maxSteps) {
      log(`\n${C.amber}⚠${C.reset} ${C.amber}Maximum steps (${maxSteps}) reached.${C.reset} ${C.muted}Task may not be complete.${C.reset}`);
      if (!finalSummary) {
        finalSummary = `Task did not complete within ${maxSteps} steps. Review the conversation and try again.`;
      }
    }

    const elapsedSec = Math.round((Date.now() - state.taskStartTime) / 1000);

    if (finalSummary) {
      log('');
      log(`${C.green}✓${C.reset} ${C.green}${C.bold}Agent 1 completed${C.reset} ${C.muted}(${step} steps, ${elapsedSec}s)${C.reset}`);
      log(`${C.muted}Final response:${C.reset}`);
      const summaryLines = finalSummary.split('\n');
      log(`${BG_PANEL}${C.reset} ${C.primary}${C.bold}${(summaryLines[0] || '').slice(0, 70)}${C.reset} ${BG_RESET}`);
      for (const line of summaryLines.slice(1, 5)) {
        log(`  ${C.secondary}${line}${C.reset}`);
      }
    } else if (needsHelp) {
      log('');
      log(`${C.amber}⚠${C.reset} ${C.amber}${C.bold}Agent 1 needs help${C.reset} ${C.muted}(${step} steps, ${elapsedSec}s)${C.reset}`);
      log(`  ${C.secondary}${needsHelp}${C.reset}`);
    } else {
      log('');
      log(`${C.muted}Agent 1 finished${C.reset} ${C.muted}(${step} steps, ${elapsedSec}s)${C.reset}`);
    }
    // Show action history if any
    if (state.actionHistory.length > 0) {
      log('');
      log(`${C.muted}History${C.reset} ${C.muted}(${state.actionHistory.length})${C.reset}`);
      for (const entry of state.actionHistory.slice(-8)) {
        const reasoning = entry.reasoning.length > 50 ? entry.reasoning.slice(0, 50) + '…' : entry.reasoning;
        log(`  ${C.muted}${entry.step}.${C.reset} ${C.cyan}${entry.action}${C.reset} ${C.secondary}${reasoning}${C.reset}`);
      }
    }

    return {
      status: finalSummary ? 'completed' as const : needsHelp ? 'needs_help' as const : 'failed' as const,
      summary: finalSummary,
      needsHelp,
      steps: step,
    };
  } catch (error) {
    log(`\n${C.red}✗${C.reset} ${C.red}Agent 1 failed${C.reset} ${C.muted}at step ${step}:${C.reset} ${(error as Error).message}`);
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
  // OpenCode-style welcome: minimal, centered prompt area
  log(`\n${C.purple}${C.bold}◆ BashirWeb Agent 1${C.reset} ${C.muted}— interactive mode${C.reset}`);
  log(`${C.muted}Type your task below. "exit" or Ctrl+C to quit.${C.reset}`);
  log(`${C.muted}${'─'.repeat(50)}${C.reset}`);
  log(`${C.muted}shortcuts:${C.reset} ${C.secondary}exit${C.reset} ${C.muted}quit${C.reset} ${C.muted}reconnect${C.reset}`);
  log('');

  while (true) {
    // Check if the extension is still connected
    if (!state.extensionConnected) {
      log(`${C.amber}⚠${C.reset} ${C.amber}Extension not connected.${C.reset} ${C.muted}Type "reconnect" or "exit".${C.reset}`);
    }

    const input = await readLine(`\n${C.purple}${C.bold}❯${C.reset} `);
    const trimmed = input.trim();

    if (!trimmed) continue;
    if (trimmed === 'exit' || trimmed === 'quit' || trimmed === '/exit') {
      log(`\n${C.green}👋${C.reset} ${C.green}Goodbye! Thanks for using BashirWeb.${C.reset}`);
      return;
    }
    if (trimmed === 'reconnect') {
      log(`${C.muted}Waiting for extension to reconnect…${C.reset}`);
      for (let i = 0; i < 360; i++) {
        if (state.extensionConnected) {
          log(`${C.green}✓${C.reset} ${C.green}Extension reconnected.${C.reset}`);
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!state.extensionConnected) {
        log(`${C.red}✗${C.reset} ${C.red}Extension did not reconnect${C.reset} ${C.muted}in 3 min — type "reconnect" or "exit".${C.reset}`);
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
          log(`\n${C.amber}⚠${C.reset} ${C.amber}CAPTCHA detected${C.reset} ${C.muted}on tab ${captchaTabId} — auto-solving…${C.reset}`);
          if (typeof body.requestId === 'string') {
            resolveRequest(state, body.requestId, { captchaDetected: true, tabId: body.tabId });
          }
        }

        if (body.type === 'captcha_resolved') {
          state.lastCaptchaDetected = null;
          log(`${C.green}✓${C.reset} ${C.green}CAPTCHA resolved.${C.reset} ${C.muted}Resuming…${C.reset}\n`);
          if (typeof body.requestId === 'string') {
            resolveRequest(state, body.requestId, { captchaResolved: true, tabId: body.tabId });
          }
        }

        if (body.type === 'ai_thinking') {
          // Show live AI thinking text in the terminal (non-JSON only)
          const thinkingText = (body.text as string) || '';
          if (thinkingText && state.showThinking) {
            if (state.spinnerActive) {
              state.spinnerActive = false;
              process.stdout.write('\r' + ' '.repeat(60) + '\r');
            }
            // Filter out raw JSON fragments — show only natural language thinking
            const cleaned = thinkingText
              .replace(/\{[^}]*\}/g, '')
              .replace(/\[.*?\]/g, '')
              .replace(/"[^"]*"/g, '')
              .trim();
            if (cleaned) {
              const lines = cleaned.split('\n').filter(l => l.trim().length > 0);
              const lastLines = lines.slice(-2);
              for (const line of lastLines) {
                const truncated = line.length > 90 ? line.slice(0, 90) + '…' : line;
                log(`${C.purple}◆${C.reset} ${C.secondary}${truncated}${C.reset}`);
              }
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

  // OpenCode-style header: logo + project info + service status
  const cwd = process.cwd();
  const cwdShort = cwd.replace(REPO_ROOT, '~');
  log(`\n${C.purple}${C.bold}◆ BashirWeb${C.reset} ${C.muted}·${C.reset} ${C.cyan}Agent 1${C.reset} ${C.muted}·${C.reset} ${C.secondary}Chrome Extension Bridge${C.reset}`);
  log(`${C.muted}${cwdShort}${C.reset} ${C.muted}·${C.reset} ${C.muted}port ${port}${C.reset}`);
  log(`${C.green}●${C.reset} ${C.secondary}Service running${C.reset} ${C.muted}→${C.reset} ${C.cyan}http://${host}:${port}${C.reset}`);
  log(`${C.gray}  ${C.gray}Auth token:${C.reset} ${C.yellow}${AUTH_TOKEN}${C.reset}`);
  log(`${C.gray}  ${C.gray}Copy the token and paste it into the Chrome extension popup.${C.reset}`);
  log(`${C.gray}  ${C.gray}Full access:${C.reset} ${fullAccess ? C.green + 'YES' + C.reset : C.yellow + 'NO' + C.reset}    ${C.gray}No-sandbox:${C.reset} ${noSandbox ? C.green + 'YES' + C.reset : C.yellow + 'NO' + C.reset}\n`);

  // Extension health check interval
  const healthInterval = setInterval(() => {
    if (state.extensionConnected && Date.now() - state.extensionLastSeen > 15_000) {
      state.extensionConnected = false;
      log(`${C.amber}⚠${C.reset} ${C.amber}Extension connection lost${C.reset} ${C.muted}— type "reconnect" or "exit".${C.reset}`);
    }
  }, 5_000);

  // Wait for the extension to connect
  log(`${C.muted}Waiting for extension…${C.reset}`);
  log(`${C.muted}Load from:${C.reset} ${join(REPO_ROOT, 'packages/chrome-extension')}`);
  log(`${C.muted}chrome://extensions → Developer mode → Load unpacked${C.reset}`);
  log(`${C.muted}Paste auth token in popup → Connect${C.reset}\n`);

  for (let i = 0; i < 360; i++) {
    if (state.extensionConnected) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  if (!state.extensionConnected) {
    log(`\n${C.red}✗${C.reset} ${C.red}Extension did not connect${C.reset} ${C.muted}in 3 minutes.${C.reset}`);
    log(`  ${C.muted}Check extension is loaded and token is correct.${C.reset}`);
    clearInterval(healthInterval);
    cleanupAllRequests(state, 'Service shutting down');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.exit(1);
  }

  log(`${C.green}✓${C.reset} ${C.green}Extension connected${C.reset} ${C.muted}— ready to go.${C.reset}\n`);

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
