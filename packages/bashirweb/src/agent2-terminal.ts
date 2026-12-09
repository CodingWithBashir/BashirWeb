/**
 * Agent 2 Terminal — Computer Agent Bridge (library module)
 *
 * Exposes `startAgent2Terminal()` which starts a local HTTP bridge service that
 * the BashirWeb Chrome extension connects to. Agent 2 uses the SAME Chrome
 * extension + AI chat tab as its reasoning engine (no Ollama, no local model
 * needed) — identical to Agent 1's approach. The difference is that Agent 2
 * executes LOCAL filesystem and terminal commands, while Agent 1 executes
 * browser actions.
 *
 * Architecture:
 * - The terminal starts an HTTP bridge (ping/poll/respond/event protocol)
 *   on a local port with an auth token
 * - The Chrome extension connects with the auth token
 * - Agent 2 sends the user's task to the AI chat tab via the extension
 * - The AI responds with JSON actions (read_file, write_file, list_files,
 *   run_command, done, needsHelp, ...)
 * - Agent 2 executes these actions LOCALLY (on the computer, not in the browser)
 * - Observations are fed back to the AI via the extension for the next decision
 * - Multi-turn: the user can ask another task after each completion
 *
 * Auth token flow:
 * 1. Terminal generates a short auth token
 * 2. User pastes token into the Chrome extension popup
 * 3. Extension uses the token for ALL requests to the terminal (ping, poll, respond)
 * 4. AI responses from the chat tab are relayed through the extension to the terminal
 * 5. Terminal output (file reads, command results) is sent back through the
 *    extension to the AI for the next reasoning step
 *
 * Usage:
 * ```ts
 * import { startAgent2Terminal } from 'bashirweb';
 *
 * await startAgent2Terminal({
 *   permission: 'execute',  // observe | execute-safe | execute | full
 *   cwd: process.cwd(),
 *   port: 8766,
 * });
 * ```
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as readline from 'node:readline';
import { execFile, type ChildProcess } from 'node:child_process';
import { readFile, writeFile, readdir, stat, mkdir, unlink, access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';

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

function createSpinner(label: string, log: (line: string) => void): Spinner {
  let frameIdx = 0;
  let currentLine: string | null = null;
  let stopped = false;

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
    },
  };
}

/** Format a decision for beautiful display — no raw JSON. */
function formatDecision2(decision: { action: string; path?: string; command?: string; value?: string; reasoning?: string; summary?: string; reason?: string }, step: number, confidence: 'json' | 'text' = 'json'): string {
  const lines: string[] = [];

  lines.push(`${C.bold}${C.bgBlue} 🤖 AI Decision ${C.reset}${C.reset} ${C.gray}[Step ${step}]${C.reset} ${confidence === 'json' ? `${C.green}· JSON parsed${C.reset}` : `${C.yellow}· text inferred${C.reset}`}`);

  let actionColor = C.cyan;
  if (decision.action === 'done') actionColor = C.green;
  else if (decision.action === 'needsHelp') actionColor = C.yellow;

  lines.push(`${C.gray}  action:${C.reset}  ${actionColor}${C.bold}${decision.action}${C.reset}`);

  if (decision.path) {
    lines.push(`${C.gray}  path:${C.reset}      ${C.yellow}${decision.path}${C.reset}`);
  }
  if (decision.command) {
    lines.push(`${C.gray}  command:${C.reset} ${C.yellow}${decision.command.slice(0, 80)}${C.reset}`);
  }
  if (decision.value != null) {
    const val = String(decision.value);
    const truncated = val.length > 80 ? val.slice(0, 80) + '…' : val;
    lines.push(`${C.gray}  value:${C.reset}     ${C.yellow}${truncated}${C.reset}`);
  }
  if (decision.summary) {
    lines.push(`${C.gray}  summary:${C.reset} ${C.green}${decision.summary.slice(0, 120)}${decision.summary.length > 120 ? '…' : ''}${C.reset}`);
  }
  if (decision.reasoning) {
    lines.push(`${C.gray}  reasoning:${C.reset} ${C.green}${decision.reasoning.slice(0, 120)}${decision.reasoning.length > 120 ? '…' : ''}${C.reset}`);
  }
  if (decision.reason) {
    lines.push(`${C.gray}  reason:${C.reset}   ${C.yellow}${decision.reason.slice(0, 120)}${C.reset}`);
  }

  return lines.join('\n');
}


/** Render a progress bar: [████████████░░░░░░░░] 4/30 */
function progressBar2(current: number, max: number, width = 20): string {
  const filled = Math.round((current / max) * width);
  const empty = width - filled;
  const bar = '█'.repeat(filled) + '░'.repeat(empty);
  return `${C.cyan}${bar}${C.reset} ${C.white}${current}/${max}${C.reset}`;
}

/** Format an observation for clean terminal display. */
function formatObservation2(obs: string): string {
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

export interface Agent2TerminalOptions {
  /** Local service port (default: 8766). */
  port?: number;
  /** Local service host (default: 127.0.0.1). */
  host?: string;
  /** Permission level: observe (read-only) | execute-safe (allowlisted) | execute (all commands) | full. */
  permission?: 'observe' | 'execute-safe' | 'execute' | 'full';
  /** Working directory for filesystem and terminal operations (default: cwd). */
  cwd?: string;
  /** Root directories that operations are confined to (default: [cwd]). */
  roots?: string[];
  /** Maximum reasoning steps per task (default: 25). */
  maxSteps?: number;
  /** Per-step timeout in ms (default: 60000). */
  stepTimeoutMs?: number;
  /** AI response timeout in ms (default: 120000). */
  responseTimeoutMs?: number;
  /** Audit callback for every permission check. */
  onAudit?: (entry: { at: string; action: string; allowed: boolean; reason?: string }) => void;
  /** Log callback. */
  onLog?: (line: string) => void;
}

export interface Agent2TaskResult {
  status: 'completed' | 'needs_help' | 'failed';
  summary: string | null;
  needsHelp: string | null;
  steps: number;
}

// ── Short token generation ────────────────────────────────────────────────

function generateShortToken(length = 10): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#$%&*'.split('');
  let token = '';
  const bytes = Buffer.alloc(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < length; i++) {
    const byteVal = bytes[i] ?? 0;
    token += chars[byteVal % chars.length] ?? 'A';
  }
  return token;
}

// ── Origin validation ──────────────────────────────────────────────────────

function isAllowedOrigin(origin: string | null | undefined, host: string, port: number): boolean {
  if (!origin) return true;
  const allowed = [`http://${host}:${port}`, `http://localhost:${port}`];
  return allowed.some((a) => origin === a || origin.startsWith(a + '/'));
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

interface Agent2State {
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
}

function createState(authToken: string): Agent2State {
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
  };
}

function authenticate(req: IncomingMessage, state: Agent2State): boolean {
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
  state: Agent2State,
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

function resolveRequest(state: Agent2State, requestId: string, data: unknown): boolean {
  const pending = state.pendingRequests.get(requestId);
  if (pending) {
    clearTimeout(pending.timer);
    state.pendingRequests.delete(requestId);
    pending.resolve(data);
    return true;
  }
  return false;
}

function rejectRequest(state: Agent2State, requestId: string, error: Error): boolean {
  const pending = state.pendingRequests.get(requestId);
  if (pending) {
    clearTimeout(pending.timer);
    state.pendingRequests.delete(requestId);
    pending.reject(error);
    return true;
  }
  return false;
}

function cleanupAllRequests(state: Agent2State, reason: string): void {
  for (const [, pending] of state.pendingRequests) {
    clearTimeout(pending.timer);
    pending.reject(new Error(reason));
  }
  state.pendingRequests.clear();
}

// ── HTTP server helpers ───────────────────────────────────────────────────

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  authRequired = false,
  origin: string | null | undefined,
  host: string,
  port: number,
): void {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const allowedOrigin = isAllowedOrigin(origin, host, port) ? origin : null;
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
  }
  if (authRequired) {
    headers['WWW-Authenticate'] = 'Bearer realm="bashirweb-agent2"';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk.toString();
      if (data.length > 10_000_000) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

// ── Agent 2 reasoning loop ─────────────────────────────────────────────────

interface AiDecision {
  action: string;
  path?: string;
  content?: string;
  command?: string;
  reasoning?: string;
  summary?: string;
  verified?: boolean;
  _confidence?: 'json' | 'text';
}

/**
 * Sanitizes a path/command string by stripping markdown link syntax
 * and trailing noise from the AI's response.
 */
function sanitizePath(raw: string): string {
  if (!raw) return '';
  let path = raw.trim();
  // Strip markdown link syntax: [text](path) -> path
  const markdownMatch = path.match(/\]\(([^)]+)\)/);
  if (markdownMatch) {
    path = markdownMatch[1] ?? path;
  } else {
    const bracketMatch = path.match(/^\[([^\]]+)\]/);
    if (bracketMatch) {
      path = bracketMatch[1] ?? path;
    }
  }
  // Strip trailing punctuation and quotes
  path = path.replace(/[\)\],;.]+$/, '').replace(/^["']|["']$/g, '');
  return path.trim();
}

function sanitizeReasoning2(raw: string): string {
  if (!raw) return '';
  let text = raw.trim();
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/[\[\]]/g, '');
  return text.trim();
}

/**
 * Infers an action from plain-text AI responses when JSON parsing fails.
 * Understands natural language: "read the file foo.txt", "list files in src",
 * "run npm install", "I'm done", etc.
 */
function inferActionFromText2(text: string, agentLabel: string): AiDecision {
  const lower = text.toLowerCase();

  // ── Done: AI says task is complete ──
  if (/(task is complete|task complete|all done|finished|completed|final answer|here is (the|my) (answer|summary|result))/i.test(lower)) {
    const summaryMatch = text.match(/(?:summary|answer|result)[:\s]*(.{10,500})/i);
    const summary = summaryMatch?.[1]?.trim() || text.slice(0, 200).trim();
    return { action: 'done', summary, verified: true, _confidence: 'text' };
  }

  // ── Needs help: AI says it cannot continue ──
  if (/(cannot|can't|unable to|need help|stuck|don't know|do not know|no idea)/i.test(lower)) {
    return { action: 'needsHelp', reasoning: text.slice(0, 200).trim(), _confidence: 'text' };
  }

  // ── Read file: extract path ──
  const readMatch = text.match(/(?:read|open|cat|view|show)\s+(?:the\s+)?(?:file\s+)?[`"']?([\w.\/\\-]+\.\w{1,5})[`"']?/i);
  if (readMatch && readMatch[1]) {
    return { action: 'read_file', path: sanitizePath(readMatch[1]), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Write file: extract path and content ──
  const writeMatch = text.match(/(?:write|create|save|make)\s+(?:a\s+)?(?:file\s+)?[`"']?([\w.\/\\-]+\.\w{1,5})[`"']?\s*(?:with|containing|content:|:)\s*[`"']([^`"']{1,500})[`"']?/i);
  if (writeMatch && writeMatch[1] && writeMatch[2]) {
    return { action: 'write_file', path: sanitizePath(writeMatch[1]), content: writeMatch[2], reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── List files ──
  const listMatch = text.match(/(?:list|ls|show|display)\s+(?:files|contents|directories)?\s*(?:in|from)?\s*[`"']?([\w.\/\\-]*)?[`"']?/i);
  if (listMatch && /(list|ls|show files|list files|show contents|list contents)/i.test(lower)) {
    const path = listMatch[1] || '.';
    return { action: 'list_files', path: sanitizePath(path), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Run command ──
  const runMatch = text.match(/(?:run|execute|exec)\s+(?:the\s+)?(?:command\s+)?[`"']([^`"']{1,300})[`"']/i);
  if (runMatch && runMatch[1]) {
    return { action: 'run_command', command: sanitizePath(runMatch[1]), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Create directory ──
  const mkdirMatch = text.match(/(?:create|make|mkdir)\s+(?:a\s+)?(?:directory|dir)\s+[`"']?([\w.\/\\-]+)[`"']?/i);
  if (mkdirMatch && mkdirMatch[1]) {
    return { action: 'create_directory', path: sanitizePath(mkdirMatch[1]), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Delete file ──
  const delMatch = text.match(/(?:delete|remove|rm|erase)\s+(?:the\s+)?(?:file\s+)?[`"']?([\w.\/\\-]+)[`"']?/i);
  if (delMatch && delMatch[1]) {
    return { action: 'delete_file', path: sanitizePath(delMatch[1]), reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Wait ──
  const waitMatch = text.match(/(?:wait|wait for)\s+(?:about\s+|for\s+)?(\d+)\s*(ms|seconds|secs|s)?/i);
  if (waitMatch) {
    let ms = parseInt(waitMatch[1] ?? '1000', 10);
    if (waitMatch[2] && /s/i.test(waitMatch[2])) ms *= 1000;
    return { action: 'wait', reasoning: `Waiting ${ms}ms — ${text.slice(0, 100).trim()}` };
  }

  // ── Inspect: default fallback — inspect the workspace
  if (/(inspect|check|examine|analyze|look at|what (is|are)|show me)/i.test(lower)) {
    return { action: 'inspect', reasoning: text.slice(0, 150).trim(), _confidence: 'text' };
  }

  // ── Final fallback: inspect the workspace so the AI gets more context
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
    if (action === 'read_file') {
      if (!obj['path']) return { action: 'needsHelp', reasoning: 'read_file action missing path' };
      return { action: 'read_file', path: sanitizePath(obj['path'] as string), reasoning: sanitizeReasoning2((obj['reasoning'] as string) || '') };
    }
    if (action === 'write_file') {
      if (!obj['path'] || obj['content'] == null) return { action: 'needsHelp', reasoning: 'write_file action missing path or content' };
      return { action: 'write_file', path: sanitizePath(obj['path'] as string), content: obj['content'] as string, reasoning: sanitizeReasoning2((obj['reasoning'] as string) || '') };
    }
    if (action === 'list_files') {
      if (!obj['path']) return { action: 'needsHelp', reasoning: 'list_files action missing path' };
      return { action: 'list_files', path: sanitizePath(obj['path'] as string), reasoning: sanitizeReasoning2((obj['reasoning'] as string) || '') };
    }
    if (action === 'run_command') {
      if (!obj['command']) return { action: 'needsHelp', reasoning: 'run_command action missing command' };
      return { action: 'run_command', command: sanitizePath(obj['command'] as string), reasoning: sanitizeReasoning2((obj['reasoning'] as string) || '') };
    }
    if (action === 'create_directory') {
      if (!obj['path']) return { action: 'needsHelp', reasoning: 'create_directory action missing path' };
      return { action: 'create_directory', path: sanitizePath(obj['path'] as string), reasoning: sanitizeReasoning2((obj['reasoning'] as string) || '') };
    }
    if (action === 'delete_file') {
      if (!obj['path']) return { action: 'needsHelp', reasoning: 'delete_file action missing path' };
      return { action: 'delete_file', path: sanitizePath(obj['path'] as string), reasoning: sanitizeReasoning2((obj['reasoning'] as string) || '') };
    }
    if (action === 'inspect') {
      return { action: 'inspect', reasoning: (obj['reasoning'] as string) || '' };
    }
    if (action === 'wait') {
      return { action: 'wait', reasoning: (obj['reasoning'] as string) || '' };
    }

    return { action: 'needsHelp', reasoning: `Unknown action: ${action}` };
  } catch {
    // Step 2: JSON parsing failed — infer action from plain text
    return inferActionFromText2(text, 'Agent 2');
  }
}

function buildSystemPrompt(step: number, maxSteps: number, permission: string): string {
  const tools = [
    '{"action":"read_file","path":"<relative-path>","reasoning":"<why>"} - Read a file from the local filesystem',
    '{"action":"write_file","path":"<relative-path>","content":"<text>","reasoning":"<why>"} - Write content to a file',
    '{"action":"list_files","path":"<relative-path>","reasoning":"<why>"} - List files and directories in a path',
    '{"action":"run_command","command":"<shell-command>","reasoning":"<why>"} - Run a shell command on the local machine',
    '{"action":"create_directory","path":"<relative-path>","reasoning":"<why>"} - Create a new directory',
    '{"action":"delete_file","path":"<relative-path>","reasoning":"<why>"} - Delete a file',
    '{"action":"inspect","reasoning":"<why>"} - Show current directory and recent file summary',
    '{"action":"wait","reasoning":"<why>"} - Wait briefly before the next action',
    '{"action":"done","summary":"<final answer>","verified":true} - Task is complete, provide final answer',
    '{"action":"needsHelp","reason":"<why you cannot continue>"} - You need user assistance',
  ];

  const permissionInfo =
    permission === 'observe'
      ? 'You have READ-ONLY access. You can list files and read files, but CANNOT write, run commands, or delete.'
      : permission === 'execute-safe'
        ? 'You can read files, list directories, and run SAFE commands (ls, cat, echo, find, grep, etc.). Dangerous commands (rm, sudo, chmod, etc.) are blocked.'
        : permission === 'execute'
          ? 'You can read files, write files, list directories, and run ANY shell command within the allowed root directories.'
          : 'You have FULL ACCESS. You can perform any filesystem or terminal operation without restrictions.';

  return `You are BashirWeb Agent 2, an autonomous computer automation agent.
${permissionInfo}

You control a local computer through a permission-gated terminal. You must decide the next single action each turn.

Return your decision as clean JSON (preferred) OR as plain text describing what you want to do. The system understands both formats. JSON format:
${tools.join('\n')}

You may also respond in natural language, for example:
- "Read the file src/app.ts"
- "Run npm install"
- "List files in the src directory"
- "The task is complete. Summary: I created the file."

Rules:
- Never invent actions. Only use the actions listed above.
- All paths are relative to the working directory. Do not use absolute paths outside the allowed roots.
- Always verify your actions worked by reading back or inspecting afterward.
- If a command or file operation fails, adapt your approach.
- Preserve conversation context — remember what you've already done and observed.
- When the task is fully complete, return done with a clear summary of what you accomplished.
- JSON is preferred for precision, but plain text is fully supported.

Step ${step} of ${maxSteps} maximum.`;
}

async function askAi(
  state: Agent2State,
  message: string,
  stepNumber: number,
  responseTimeoutMs: number,
  log: (line: string) => void,
): Promise<string> {
  const conversationContext = state.conversationHistory.length > 0
    ? `\n\nConversation so far:\n${state.conversationHistory.map((h, i) => `${i + 1}. ${h}`).join('\n')}`
    : '';

  const prompt = `${message}${conversationContext}`;

  const spinner = createSpinner(`AI is thinking…  (step ${stepNumber})`, log);

  try {
    // Send to the AI chat tab via the extension (same as Agent 1)
    const result = (await sendToExtension(state, 'submit_prompt', {
      text: prompt,
      timeout: responseTimeoutMs,
    }, responseTimeoutMs)) as { text?: string } | null;

    spinner.stop();

    const responseText = result?.text || '';
    if (!responseText || responseText.trim().length === 0) {
      throw new Error('AI returned an empty response');
    }

    log(`${C.green}✓ AI responded${C.reset} ${C.gray}(${responseText.length} chars, ${state.conversationHistory.length} prior turns)${C.reset}`);

    // Record in conversation history
    state.conversationHistory.push(responseText.slice(0, 2000));
    if (state.conversationHistory.length > 20) {
      state.conversationHistory = state.conversationHistory.slice(-20);
    }

    return responseText;
  } catch (err) {
    spinner.stop();
    log(`${C.red}✗ AI request failed: ${(err as Error).message}${C.reset}`);
    throw err;
  }
}

// ── Permission gating ─────────────────────────────────────────────────────

interface PermissionConfig {
  permission: 'observe' | 'execute-safe' | 'execute' | 'full';
  cwd: string;
  roots: string[];
  onAudit?: (entry: { at: string; action: string; allowed: boolean; reason?: string }) => void;
}

function audit(cfg: PermissionConfig, action: string, allowed: boolean, reason?: string): void {
  cfg.onAudit?.({ at: new Date().toISOString(), action, allowed, reason });
}

function isPathAllowed(cfg: PermissionConfig, targetPath: string): boolean {
  const resolved = resolve(cfg.cwd, targetPath);
  return cfg.roots.some((root) => {
    const resolvedRoot = resolve(cfg.cwd, root);
    return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + '/');
  });
}

const SAFE_COMMAND_PREFIXES = ['ls', 'cat', 'echo', 'find', 'grep', 'head', 'tail', 'wc', 'pwd', 'date', 'whoami', 'env', 'file', 'which', 'type', 'tree', 'du', 'df', 'stat'];

function isSafeCommand(command: string): boolean {
  const trimmed = command.trim();
  const firstWord = trimmed.split(/\s+/)[0];
  if (firstWord && SAFE_COMMAND_PREFIXES.includes(firstWord)) return true;
  // Also allow pipes starting with safe commands
  if (trimmed.startsWith('ls ') || trimmed.startsWith('cat ') || trimmed.startsWith('grep ') || trimmed.startsWith('find ') || trimmed.startsWith('echo ')) return true;
  return false;
}

function checkPermission(cfg: PermissionConfig, action: string, detail: string): { allowed: boolean; reason?: string } {
  switch (action) {
    case 'read_file':
    case 'list_files':
    case 'inspect':
      return { allowed: true };

    case 'write_file':
    case 'create_directory':
      if (cfg.permission === 'observe') return { allowed: false, reason: 'Write operations not allowed in observe mode' };
      if (!isPathAllowed(cfg, detail)) return { allowed: false, reason: `Path outside allowed roots: ${detail}` };
      return { allowed: true };

    case 'delete_file':
      if (cfg.permission === 'observe' || cfg.permission === 'execute-safe') return { allowed: false, reason: 'Delete not allowed at this permission level' };
      if (!isPathAllowed(cfg, detail)) return { allowed: false, reason: `Path outside allowed roots: ${detail}` };
      return { allowed: true };

    case 'run_command':
      if (cfg.permission === 'observe') return { allowed: false, reason: 'Command execution not allowed in observe mode' };
      if (cfg.permission === 'execute-safe' && !isSafeCommand(detail)) {
        return { allowed: false, reason: `Command not in safe allowlist: ${detail.slice(0, 50)}` };
      }
      return { allowed: true };

    default:
      return { allowed: false, reason: `Unknown action: ${action}` };
  }
}

// ── Local action execution ─────────────────────────────────────────────────

async function executeLocalAction(
  state: Agent2State,
  decision: AiDecision,
  cfg: PermissionConfig,
  log: (line: string) => void,
): Promise<string> {
  const { action } = decision;

  switch (action) {
    case 'read_file': {
      const check = checkPermission(cfg, 'read_file', decision.path || '');
      audit(cfg, `read_file:${decision.path}`, check.allowed, check.reason);
      if (!check.allowed) return `Permission denied: ${check.reason}`;
      log(`  → Reading file: ${decision.path}`);
      try {
        const content = await readFile(resolve(cfg.cwd, decision.path!), 'utf-8');
        const truncated = content.length > 5000 ? content.slice(0, 5000) + `\n... (${content.length - 5000} more chars)` : content;
        return `Read file "${decision.path}" (${content.length} chars):\n${truncated}`;
      } catch (error) {
        return `Failed to read "${decision.path}": ${(error as Error).message}`;
      }
    }

    case 'write_file': {
      const check = checkPermission(cfg, 'write_file', decision.path || '');
      audit(cfg, `write_file:${decision.path}`, check.allowed, check.reason);
      if (!check.allowed) return `Permission denied: ${check.reason}`;
      log(`  → Writing file: ${decision.path} (${(decision.content?.length || 0)} chars)`);
      try {
        await writeFile(resolve(cfg.cwd, decision.path!), decision.content || '', 'utf-8');
        return `Wrote ${(decision.content?.length || 0)} chars to "${decision.path}" successfully.`;
      } catch (error) {
        return `Failed to write "${decision.path}": ${(error as Error).message}`;
      }
    }

    case 'list_files': {
      const check = checkPermission(cfg, 'list_files', decision.path || '');
      audit(cfg, `list_files:${decision.path}`, check.allowed, check.reason);
      if (!check.allowed) return `Permission denied: ${check.reason}`;
      log(`  → Listing files in: ${decision.path || '.'}`);
      try {
        const entries = await readdir(resolve(cfg.cwd, decision.path || '.'), { withFileTypes: true });
        const lines = entries.slice(0, 100).map((e) => {
          const suffix = e.isDirectory() ? '/' : '';
          return `${e.name}${suffix}`;
        });
        return `Listed ${entries.length} entries in "${decision.path || '.'}":\n${lines.join('\n')}`;
      } catch (error) {
        return `Failed to list "${decision.path || '.'}": ${(error as Error).message}`;
      }
    }

    case 'run_command': {
      const check = checkPermission(cfg, 'run_command', decision.command || '');
      audit(cfg, `run_command:${decision.command?.slice(0, 50)}`, check.allowed, check.reason);
      if (!check.allowed) return `Permission denied: ${check.reason}`;
      log(`  ${C.blue}→ Running:${C.reset} ${C.yellow}${decision.command?.slice(0, 60)}${C.reset}`);
      return new Promise<string>((resolve) => {
        execFile('/bin/bash', ['-c', decision.command || ''], {
          cwd: cfg.cwd,
          timeout: 30_000,
          maxBuffer: 64 * 1024,
        }, (error, stdout, stderr) => {
          if (error) {
            resolve(`Command failed: ${error.message}\n${stderr || ''}`);
          } else {
            const out = stdout || '';
            const err = stderr || '';
            const truncated = out.length > 5000 ? out.slice(0, 5000) + `\n... (${out.length - 5000} more chars)` : out;
            const result = `Command output:\n${truncated}`;
            if (err) resolve(`${result}\nStderr:\n${err.slice(0, 2000)}`);
            else resolve(result);
          }
        });
      });
    }

    case 'create_directory': {
      const check = checkPermission(cfg, 'create_directory', decision.path || '');
      audit(cfg, `create_directory:${decision.path}`, check.allowed, check.reason);
      if (!check.allowed) return `Permission denied: ${check.reason}`;
      log(`  ${C.blue}→ Creating dir:${C.reset} ${C.yellow}${decision.path}${C.reset}`);
      try {
        await mkdir(resolve(cfg.cwd, decision.path!), { recursive: true });
        return `Created directory "${decision.path}" successfully.`;
      } catch (error) {
        return `Failed to create directory "${decision.path}": ${(error as Error).message}`;
      }
    }

    case 'delete_file': {
      const check = checkPermission(cfg, 'delete_file', decision.path || '');
      audit(cfg, `delete_file:${decision.path}`, check.allowed, check.reason);
      if (!check.allowed) return `Permission denied: ${check.reason}`;
      log(`  ${C.blue}→ Deleting:${C.reset} ${C.yellow}${decision.path}${C.reset}`);
      try {
        await unlink(resolve(cfg.cwd, decision.path!));
        return `Deleted "${decision.path}" successfully.`;
      } catch (error) {
        return `Failed to delete "${decision.path}": ${(error as Error).message}`;
      }
    }

    case 'inspect': {
      log(`  ${C.blue}→ Inspecting workspace…${C.reset}`);
      try {
        const entries = await readdir(cfg.cwd, { withFileTypes: true });
        const dirs = entries.filter((e) => e.isDirectory()).map((e) => `${e.name}/`);
        const files = entries.filter((e) => e.isFile()).map((e) => e.name);
        return `Working directory: ${cfg.cwd}\nDirectories (${dirs.length}):\n${dirs.slice(0, 30).join('\n') || '  (none)'}\nFiles (${files.length}):\n${files.slice(0, 30).join('\n') || '  (none)'}`;
      } catch (error) {
        return `Inspect failed: ${(error as Error).message}`;
      }
    }

    case 'wait': {
      log(`  ${C.blue}→ Waiting briefly…${C.reset}`);
      await new Promise((r) => setTimeout(r, 2000));
      return 'Waited 2 seconds.';
    }

    default:
      return `Unknown action: ${action}`;
  }
}

// ── Agent 2 task loop ─────────────────────────────────────────────────────

async function runAgent2Task(
  state: Agent2State,
  goal: string,
  options: Required<Pick<Agent2TerminalOptions, 'maxSteps' | 'stepTimeoutMs' | 'responseTimeoutMs' | 'permission' | 'cwd'>> & { roots: string[]; onAudit?: (entry: { at: string; action: string; allowed: boolean; reason?: string }) => void },
  log: (line: string) => void,
): Promise<Agent2TaskResult> {
  const { maxSteps, stepTimeoutMs, responseTimeoutMs, permission, cwd, roots } = options;
  const cfg: PermissionConfig = { permission, cwd, roots, onAudit: options.onAudit };

  log(`\n╔═══════════════════════════════════════════════════════════════╗`);
  log(`║  Agent 2 Task: ${goal.slice(0, 50).padEnd(50)}║`);
  log(`║  Permission: ${permission.padEnd(14)} Max steps: ${maxSteps}  ║`);
  log(`╚═══════════════════════════════════════════════════════════════╝\n`);

  let step = 0;
  let finalSummary: string | null = null;
  let needsHelp: string | null = null;
  let lastObservation = '';

  try {
    while (step < maxSteps) {
      step++;

      if (!state.extensionConnected) {
        log(`\n${C.red}${C.bold}✗ Extension disconnected at step ${step}.${C.reset}`);
        needsHelp = 'Extension disconnected during task execution.';
        break;
      }

      const systemPrompt = buildSystemPrompt(step, maxSteps, permission);
      const userMessage = step === 1
        ? `Task: ${goal}\n\nWhat is your first action? Return the JSON decision.`
        : `Continue working on the task. Here is the observation from the last action:\n\n${lastObservation}\n\nWhat is your next action? Return the JSON decision. If the task is complete, return {"action":"done","summary":"<final answer>","verified":true}.`;

      const stepPromise = (async () => {
        let aiResponse = await askAi(state, `${systemPrompt}\n\n${userMessage}`, step, responseTimeoutMs, log);
        let decision = parseAiDecision(aiResponse);

        // Auto-retry: if the AI returned non-JSON text that was inferred,
        // retry once with a gentle correction to get a clean JSON response.
        if (decision._confidence === 'text' && step < maxSteps) {
          log(`${C.gray}  AI returned text (not JSON). Retrying with correction prompt…${C.reset}`);
          const correctionPrompt = `Your previous response was plain text, not JSON. The system can understand plain text, but JSON is more precise. Please respond with ONLY a clean JSON object (no markdown, no extra text) for your next action.\n\n${userMessage}`;
          aiResponse = await askAi(state, `${systemPrompt}\n\n${correctionPrompt}`, step, responseTimeoutMs, log);
          decision = parseAiDecision(aiResponse);
        }

        return decision;
      })();

      const totalStepTimeout = responseTimeoutMs + stepTimeoutMs;
      const stepTimeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(`Step ${step} timed out after ${totalStepTimeout}ms`)), totalStepTimeout);
      });

      let decision: AiDecision;
      try {
        decision = await Promise.race([stepPromise, stepTimeoutPromise]);
      } catch (stepErr) {
        log(`\n${C.red}${C.bold}✗ ${(stepErr as Error).message}${C.reset}`);
        needsHelp = (stepErr as Error).message;
        break;
      }

      const confidence = decision._confidence ?? 'json';
      delete (decision as unknown as Record<string, unknown>)['_confidence'];
      state.actionHistory.push({ step, action: decision.action, reasoning: decision.reasoning || '' });
      log(`\n${formatDecision2(decision, step, confidence)}`);

      // Loop detection
      if (step >= 3) {
        const recentActions = state.actionHistory.slice(-3).map((a) => a.action);
        const allSame = recentActions.every((a) => a === recentActions[0]);
        if (allSame && (decision.action === 'inspect' || decision.action === 'list_files')) {
          log(`${C.yellow}${C.bold}⚠ Loop detected: AI has repeated '${decision.action}' 3+ times.${C.reset}`);
          log(`${C.gray}   Breaking loop and asking AI to take a different action.${C.reset}`);
          lastObservation = 'You have repeated the same action multiple times with the same result. Take a DIFFERENT action — read a specific file, run a command, write a file, or try a different approach. Do NOT inspect or list files again. If you truly cannot find what you need, return needsHelp with a specific reason.';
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
          }
          continue;
        }
        finalSummary = decision.summary || '';
        log(`\n${C.green}${C.bold}✓ AI marked task as done at step ${step}.${C.reset}`);
        break;
      }

      if (decision.action === 'needsHelp') {
        needsHelp = decision.reasoning || 'AI requested help';
        log(`\n${C.yellow}${C.bold}⚠ AI requested help:${C.reset} ${C.yellow}${needsHelp}${C.reset}`);
        break;
      }

      log(`${C.gray}  [Step ${step}]${C.reset} ${C.blue}→ Executing:${C.reset} ${C.bold}${decision.action}${C.reset}`);
      log(`  ${C.gray}progress:${C.reset} ${progressBar2(step, maxSteps)}`);
      lastObservation = await executeLocalAction(state, decision, cfg, log);
      log(`  ✓ ${lastObservation.slice(0, 100)}`);
    }

    if (step >= maxSteps) {
      log(`\n${C.yellow}${C.bold}⚠ Maximum steps (${maxSteps}) reached. Task may not be complete.${C.reset}`);
      if (!finalSummary) {
        finalSummary = `Task did not complete within ${maxSteps} steps. Review the conversation and try again.`;
      }
    }

    log(`\n╔═══════════════════════════════════════════════════════════════╗`);
    if (finalSummary) {
      log(`║  Agent 2 COMPLETED (${step} steps)                            ║`);
      log(`║  Final response:                                               ║`);
      const lines = finalSummary.split('\n');
      for (const line of lines.slice(0, 10)) {
        log(`║  ${line.slice(0, 56).padEnd(56)}║`);
      }
    } else if (needsHelp) {
      log(`║  Agent 2 NEEDS HELP (${step} steps)                            ║`);
      log(`║  ${needsHelp.slice(0, 56).padEnd(56)}║`);
    } else {
      log(`║  Agent 2 finished (${step} steps)                               ║`);
    }
    log(`╚═══════════════════════════════════════════════════════════════╝`);

    return {
      status: finalSummary ? 'completed' as const : needsHelp ? 'needs_help' as const : 'failed' as const,
      summary: finalSummary,
      needsHelp,
      steps: step,
    };
  } catch (error) {
    log(`\n${C.red}${C.bold}✗ Agent 2 failed at step ${step}: ${(error as Error).message}${C.reset}`);
    return { status: 'failed' as const, summary: null, needsHelp: (error as Error).message, steps: step };
  }
}

// ── Interactive REPL ───────────────────────────────────────────────────────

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

async function runInteractiveRepl(
  state: Agent2State,
  options: Required<Pick<Agent2TerminalOptions, 'maxSteps' | 'stepTimeoutMs' | 'responseTimeoutMs' | 'permission' | 'cwd'>> & { roots: string[]; onAudit?: (entry: { at: string; action: string; allowed: boolean; reason?: string }) => void },
  log: (line: string) => void,
): Promise<void> {
  log(`\n${C.bold}${C.bgBlue}╔═══════════════════════════════════════════════════════════════╗${C.reset}`);
  log(`║  🖥️  BASHIRWEB AGENT 2 — INTERACTIVE MODE                     ║`);
  log(`║  Type your task below. Type "exit" or Ctrl+C to quit.       ║`);
  log(`╚═══════════════════════════════════════════════════════════════╝\n`);

  while (true) {
    if (!state.extensionConnected) {
      log(`\n${C.yellow}⚠ Extension is not connected.${C.reset} ${C.gray}Type "reconnect" to wait, or "exit" to quit.${C.reset}`);
    }

    const input = await readLine('\nBashirweb> ');
    const trimmed = input.trim();

    if (!trimmed) continue;
    if (trimmed === 'exit' || trimmed === 'quit' || trimmed === '/exit') {
      log(`\n${C.green}👋 Goodbye! Thanks for using BashirWeb Agent 2.${C.reset}`);
      return;
    }
    if (trimmed === 'reconnect') {
      log(`${C.gray}Waiting for extension to reconnect…${C.reset}`);
      for (let i = 0; i < 360; i++) {
        if (state.extensionConnected) {
          log(`${C.green}✓ Extension reconnected.${C.reset}`);
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
        if (i % 20 === 19) log(`${C.gray}  Waiting... (${Math.round((i + 1) * 0.5)}s / 180s)${C.reset}`);
      }
      if (!state.extensionConnected) {
        log(`${C.red}✗ Extension did not reconnect within 3 minutes. Type "reconnect" again or "exit".${C.reset}`);
      }
      continue;
    }

    await runAgent2Task(state, trimmed, options, log);
    log('');
  }
}

// ── Main entry: startAgent2Terminal ───────────────────────────────────────

/**
 * Starts the Agent 2 Computer Agent Terminal as a library function.
 *
 * Starts a local HTTP bridge, generates an auth token, waits for the
 * extension to connect, then enters an interactive `Bashirweb>` prompt.
 * Agent 2 uses the same Chrome extension + AI chat tab as its reasoning
 * engine (no Ollama needed) but executes local filesystem and terminal
 * commands instead of browser actions.
 *
 * @example
 * ```ts
 * import { startAgent2Terminal } from 'bashirweb';
 *
 * await startAgent2Terminal({ permission: 'execute', port: 8766 });
 * ```
 */
export async function startAgent2Terminal(
  options: Agent2TerminalOptions = {},
): Promise<void> {
  const port = options.port ?? 8766;
  const host = options.host ?? '127.0.0.1';
  const permission = options.permission ?? 'observe';
  const cwd = options.cwd ?? process.cwd();
  const roots = options.roots ?? [cwd];
  const maxSteps = options.maxSteps ?? 25;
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
          permission,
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

        sendJsonReq(200, { ok: true });
        return;
      }

      // Internal status endpoint
      if (url.pathname === '/v1/status' && req.method === 'GET') {
        sendJsonReq(200, {
          extensionConnected: state.extensionConnected,
          extensionLastSeen: state.extensionLastSeen,
          permission,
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

  const logo = [
    '╔══════════════════════════════════════════════════════════════════════╗',
    '║                                                                       ║',
    '║   🖥️  BASHIRWEB  —  AGENT 2  ·  Computer Agent Bridge              ║',
    '║                                                                       ║',
    '║   Filesystem  ·  Terminal  ·  Permission-Gated  ·  No Ollama       ║',
    '║                                                                       ║',
    '╚══════════════════════════════════════════════════════════════════════╝',
  ].join('\n');
  log('\n' + logo);

  log(`\n🟢 Agent 2 service running at http://${host}:${port}`);
  log(`   Auth token: ${AUTH_TOKEN}`);
  log(`   📋 Copy the token above and paste it into the Chrome extension popup.`);
  log(`   Permission: ${permission}`);
  log(`   Working dir: ${cwd}\n`);

  // Extension health check interval
  const healthInterval = setInterval(() => {
    if (state.extensionConnected && Date.now() - state.extensionLastSeen > 15_000) {
      state.extensionConnected = false;
      log(`${C.yellow}⚠ Extension connection lost${C.reset} ${C.gray}— type "reconnect" to wait, or "exit" to quit.${C.reset}`);
    }
  }, 5_000);

  // Wait for the extension to connect
  log(`${C.cyan}⏳ Waiting for Chrome extension to connect…${C.reset}`);
  log(`   📂 Load from: ${join(REPO_ROOT, 'packages/chrome-extension')}`);
  log(`   ${C.gray}Steps: chrome://extensions → Developer mode → Load unpacked${C.reset}`);
  log(`   ${C.gray}Then paste the auth token in the extension popup → Connect${C.reset}\n`);

  for (let i = 0; i < 360; i++) {
    if (state.extensionConnected) break;
    await new Promise((r) => setTimeout(r, 500));
    if (i % 20 === 19) log(`  ${C.gray}Waiting... (${Math.round((i + 1) * 0.5)}s / 180s)${C.reset}`);
  }

  if (!state.extensionConnected) {
    log(`\n${C.red}${C.bold}✗ Chrome extension did not connect within 3 minutes.${C.reset}`);
    log(`  ${C.gray}Make sure the extension is loaded and you pasted the correct auth token.${C.reset}`);
    log(`  ${C.gray}Tip: Check the extension popup for connection status.${C.reset}`);
    clearInterval(healthInterval);
    cleanupAllRequests(state, 'Service shutting down');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.exit(1);
  }

  log(`${C.green}${C.bold}✅ Chrome extension connected — you are ready to go.${C.reset}\n`);

  // Graceful shutdown
  const shutdown = (signal: string) => {
    log(`\nShutting down Agent 2 (${signal})...`);
    cleanupAllRequests(state, 'Service shutting down');
    clearInterval(healthInterval);
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Enter interactive REPL
  try {
    await runInteractiveRepl(state, {
      maxSteps,
      stepTimeoutMs,
      responseTimeoutMs,
      permission,
      cwd,
      roots,
      onAudit: options.onAudit,
    }, log);
  } catch (error) {
    log(`\nFatal error: ${(error as Error).message}`);
  } finally {
    cleanupAllRequests(state, 'Service shutting down');
    clearInterval(healthInterval);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
