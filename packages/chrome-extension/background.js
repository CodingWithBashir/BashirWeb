/**
 * BashirWeb Agent 1 Chrome Extension — Background Service Worker (MV3)
 *
 * Connects to the local BashirWeb agent service (default http://localhost:8765),
 * supporting both Agent 1 (port 8765) and Agent 2 (port 8766).
 * detects AI chat tabs (ChatGPT, DeepSeek, Gemini, Claude), submits
 * prompts through the chat website, detects completed responses, and
 * sends them back to Agent 1. Also relays browser action commands from
 * Agent 1 to content scripts in the appropriate tabs.
 *
 * Communication protocol:
 *   Extension -> Agent 1:
 *     POST /v1/extension/ping          (discovery — no auth)
 *     POST /v1/extension/poll          (authenticated — fetch pending requests)
 *     POST /v1/extension/respond       (authenticated — send back a response)
 *     POST /v1/extension/event         (authenticated — send events)
 *
 *   Agent 1 -> Extension:
 *     { type: 'submit_prompt', text }      — submit a prompt to the AI chat
 *     { type: 'execute_action', action, args } — execute a browser action
 *     { type: 'get_tabs' }                 — list detected AI tabs
 *
 *   Extension -> Agent 1:
 *     { requestId, type: 'response', data }   — response to a request
 *     { requestId, type: 'error', error }     — error for a request
 *     { type: 'captcha_detected', tabId }     — CAPTCHA detected event
 *     { type: 'captcha_resolved', tabId }     — CAPTCHA resolved event
 */

const DEFAULT_AGENT_URL = 'http://localhost:8765';
const POLL_INTERVAL_MS = 2000;
const RESPONSE_POLL_INTERVAL_MS = 800;
const RESPONSE_TIMEOUT_MS = 120_000;

// AI provider detection patterns
const PROVIDER_PATTERNS = {
  chatgpt: /(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/,
  deepseek: /(^|\.)chat\.deepseek\.com$/,
  gemini: /(^|\.)gemini\.google\.com$/,
  claude: /(^|\.)claude\.ai$/,
};

function detectProvider(url) {
  if (!url) return null;
  try {
    const hostname = new URL(url).hostname;
    for (const [name, pattern] of Object.entries(PROVIDER_PATTERNS)) {
      if (pattern.test(hostname)) return name;
    }
  } catch {
    // Invalid URL
  }
  return null;
}

// ── Connection state ──────────────────────────────────────────────────────

let agentUrl = DEFAULT_AGENT_URL;
let authToken = null;
let connected = false;
let pollTimer = null;

// Track active AI tabs
let aiTabs = new Map(); // tabId -> { url, title, provider }

// The user-selected AI reasoning tab. Set from the popup's "Use" button.
// Agent 1 sends prompts to this tab specifically, not the first one found.
let activeAiTabId = null;

// Track the current browsing/target tab (set by navigate action).
// Browser actions (click, fill, inspect, extract) operate on this tab,
// while AI prompts always go to the AI chat tab.
let targetTabId = null;

// Pending requests from Agent 1 that we need to respond to
// requestId -> { type, data, resolve, reject, timer }
const pendingRequests = new Map();

// CDP (Chrome DevTools Protocol) connection for real mouse control
// Used to send actual input events to CAPTCHA iframes and cursor actions
let cdpConnections = new Map(); // tabId -> CDP session

// Keepalive alarm to prevent MV3 service worker from being killed during
// long-running CAPTCHA solving (service workers have a ~30s lifetime).
const CAPTCHA_KEEPALIVE_ALARM = 'captcha-keepalive';

function startCaptchaKeepalive() {
  try {
    chrome.alarms.create(CAPTCHA_KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
    console.log('[CDP] Captcha keepalive alarm started');
  } catch (err) {
    console.error('[CDP] Could not start keepalive alarm:', err.message);
  }
}

function stopCaptchaKeepalive() {
  try {
    chrome.alarms.clear(CAPTCHA_KEEPALIVE_ALARM);
    console.log('[CDP] Captcha keepalive alarm stopped');
  } catch {
    // Ignore
  }
}

// ── Storage helpers ───────────────────────────────────────────────────────

async function loadConfig() {
  const data = await chrome.storage.local.get(['agentUrl', 'authToken']);
  return { agentUrl: data.agentUrl || DEFAULT_AGENT_URL, authToken: data.authToken || null };
}

async function saveConfig(url, token) {
  agentUrl = url;
  if (token) authToken = token;
  await chrome.storage.local.set({ agentUrl, authToken });
}

// ── Authentication ────────────────────────────────────────────────────────

function getAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  return headers;
}

// ── Status notifications ──────────────────────────────────────────────────

function setStatus(status, detail) {
  connected = status === 'connected';
  chrome.storage.local.set({ status, detail: detail || '', connected, agentUrl });
  notifyPopup();
  if (status === 'connected') {
    startPolling();
  } else if (status === 'disconnected') {
    stopPolling();
    scheduleReconnect();
  }
}

function notifyPopup() {
  chrome.runtime.sendMessage({ type: 'status_update', connected, agentUrl }).catch(() => {});
}

// ── Agent 1 connection ───────────────────────────────────────────────────

async function discoverAgent() {
  // First, ping without auth to discover the service
  try {
    const res = await fetch(`${agentUrl}/v1/extension/ping`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    agentUrl = data.agentUrl || agentUrl;
    return data;
  } catch (error) {
    return null;
  }
}

async function connectToAgent() {
  // Load stored token if available
  const config = await loadConfig();
  if (config.authToken) authToken = config.authToken;

  // Discover the agent service
  const pingData = await discoverAgent();
  if (!pingData) {
    setStatus('disconnected', `Cannot reach agent at ${agentUrl}`);
    return;
  }

  // If the agent requires auth and we don't have a token, try to get one
  if (pingData.authRequired && !authToken) {
    // The token is shared via the user's terminal output or config
    // The extension can also store it if the user provides it in the popup
    // For now, try connecting without auth to see if the server accepts it
    // (The server may allow the first connection to establish the token)
  }

  // Verify authentication using /v1/status (does NOT consume pending requests)
  try {
    const res = await fetch(`${agentUrl}/v1/status`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    if (res.status === 401) {
      // Auth failed — need a token
      setStatus('disconnected', 'Authentication required. Enter the token from the Agent 1 terminal in the popup.');
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    await saveConfig(agentUrl, authToken);
    setStatus('connected', `Connected to agent at ${agentUrl}`);
  } catch (error) {
    setStatus('disconnected', `Connection failed: ${error.message}`);
  }
}

function scheduleReconnect() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  setTimeout(() => {
    connectToAgent();
  }, POLL_INTERVAL_MS);
}

function startPolling() {
  // Use setInterval for fast 2-second polling. Chrome.alarms has a minimum
  // period of 1 minute, which is too slow — the terminal would time out
  // before the extension picks up requests.
  // The service worker stays alive during active fetch calls, so setInterval
  // works reliably as long as requests are being processed.
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(pollForRequests, POLL_INTERVAL_MS);

  // Also use chrome.alarms as a safety net at 1-minute intervals.
  // If the service worker is killed (Chrome kills SWs after inactivity),
  // the alarm will wake it up and restart polling.
  if (chrome.alarms) {
    chrome.alarms.clear('poll-restart', () => {
      chrome.alarms.create('poll-restart', { periodInMinutes: 1 });
    });
  }
}

async function pollForRequests() {
  if (!authToken) {
    // Re-discover
    connectToAgent();
    return;
  }
  try {
    const res = await fetch(`${agentUrl}/v1/extension/poll`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({}),
    });
    if (res.status === 401) {
      setStatus('disconnected', 'Authentication expired. Reconnect with a valid token.');
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.requests && data.requests.length > 0) {
      for (const req of data.requests) {
        processRequest(req);
      }
    }
  } catch {
    setStatus('disconnected', 'Connection lost — reconnecting...');
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (chrome.alarms) {
    chrome.alarms.clear('poll');
    chrome.alarms.clear('poll-restart');
  }
}

// ── Request processing ────────────────────────────────────────────────────

/**
 * Processes a request from Agent 1.
 * Routes it to the appropriate handler and sends back the response.
 */
async function processRequest(req) {
  const { requestId, type, data } = req;

  // Check if we already have a pending request for this ID
  if (pendingRequests.has(requestId)) return;

  try {
    let result;
    switch (type) {
      case 'submit_prompt':
        console.log('[Agent2 Debug] Processing submit_prompt, text length:', (data.text || '').length);
        result = await submitPrompt(data.text, data.timeout);
        console.log('[Agent2 Debug] submit_prompt completed, response length:', (result?.text || '').length, 'complete:', result?.complete);
        break;
      case 'execute_action':
        result = await executeAction(data.action, data.args || {}, data.timeout);
        break;
      case 'get_tabs':
        result = { ok: true, tabs: [...aiTabs.entries()].map(([tabId, info]) => ({ tabId: String(tabId), ...info })) };
        break;
      default:
        result = { ok: false, error: `Unknown request type: ${type}` };
    }

    // Send the response back to Agent 1
    await sendResponse(requestId, { ok: true, ...result });
  } catch (error) {
    console.error('[Agent2 Debug] processRequest error for', type, ':', error.message);
    await sendResponse(requestId, { ok: false, error: error.message });
  }
}

/** Sends a response back to Agent 1. */
async function sendResponse(requestId, data) {
  try {
    await fetch(`${agentUrl}/v1/extension/respond`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ requestId, ...data }),
    });
  } catch (error) {
    console.error('Failed to send response to Agent 1:', error.message);
  }
}

/** Sends an event to Agent 1. */
async function sendEvent(event) {
  try {
    await fetch(`${agentUrl}/v1/extension/event`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(event),
    });
  } catch {
    // Ignore — connection state is tracked by polling
  }
}

// ── Tab detection ─────────────────────────────────────────────────────────

async function detectAiTabs() {
  const tabs = await chrome.tabs.query({});
  const currentAiTabs = new Map();

  for (const tab of tabs) {
    if (!tab.url) continue;
    const provider = detectProvider(tab.url);
    if (provider) {
      currentAiTabs.set(tab.id, { url: tab.url, title: tab.title || '', provider });
      if (!aiTabs.has(tab.id)) {
        await sendEvent({ type: 'tab_detected', tabId: String(tab.id), url: tab.url, title: tab.title || '', provider });
      }
    }
  }

  for (const [tabId] of aiTabs) {
    if (!currentAiTabs.has(tabId)) {
      await sendEvent({ type: 'tab_closed', tabId: String(tabId) });
    }
  }

  aiTabs = currentAiTabs;

}

// ── Prompt submission ────────────────────────────────────────────────────

async function submitPrompt(text, timeout) {
  const targetTabId = await getActiveAiTabId();
  if (targetTabId == null) {
    throw new Error('No AI chat tab selected. Open an AI chat tab and click "Use" in the extension popup.');
  }

  // Ensure content script is injected
  await injectContentScript(targetTabId);

  // Wait for page to be ready
  await waitForPageReady(targetTabId);

  // Check for CAPTCHA before submitting
  const captchaCheck = await chrome.tabs.sendMessage(targetTabId, { type: 'check_captcha' }).catch(() => null);
  if (captchaCheck && captchaCheck.captchaDetected) {
    await sendEvent({ type: 'captcha_detected', tabId: String(targetTabId) });
    // Wait for the user to resolve the CAPTCHA
    await waitForCaptchaResolved(targetTabId);
    await sendEvent({ type: 'captcha_resolved', tabId: String(targetTabId) });
    // Re-check after resolution
    const recheck = await chrome.tabs.sendMessage(targetTabId, { type: 'check_captcha' }).catch(() => null);
    if (recheck && recheck.captchaDetected) {
      throw new Error('CAPTCHA still present after manual resolution attempt');
    }
  }

  // Submit the prompt
  const result = await chrome.tabs.sendMessage(targetTabId, {
    type: 'submit_prompt',
    text,
  });

  if (!result || !result.ok) {
    throw new Error(result?.error || 'Failed to submit prompt to chat tab');
  }

  // Poll for the response
  return pollForResponse(targetTabId, timeout || RESPONSE_TIMEOUT_MS);
}

async function pollForResponse(tabId, timeout) {
  const startTime = Date.now();
  let lastText = '';
  let stableCount = 0;

  while (Date.now() - startTime < timeout) {
    await new Promise((r) => setTimeout(r, RESPONSE_POLL_INTERVAL_MS));

    // Check if tab is still alive
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab) throw new Error('Tab was closed');
    } catch {
      throw new Error('Chat tab was closed before response was received');
    }

    // Check for CAPTCHA during response generation
    try {
      const captchaCheck = await chrome.tabs.sendMessage(tabId, { type: 'check_captcha' }).catch(() => null);
      if (captchaCheck && captchaCheck.captchaDetected) {
        await sendEvent({ type: 'captcha_detected', tabId: String(tabId) });
        await waitForCaptchaResolved(tabId);
        await sendEvent({ type: 'captcha_resolved', tabId: String(tabId) });
      }
    } catch {
      // Ignore
    }

    // Ask content script to check for response
    try {
      const result = await chrome.tabs.sendMessage(tabId, { type: 'check_response' });
      if (result) {
        console.log('[Agent2 Debug] pollForResponse: text length:', (result.text || '').length, 'complete:', result.complete, 'captcha:', result.captchaDetected);
      }
      if (result && result.text) {
        if (result.text === lastText) {
          stableCount++;
          // Return the response when it's stable for 3+ polls (2.4s) OR when
          // the content script explicitly marks it complete. Don't require
          // the complete flag — some providers don't render stop buttons
          // that our selectors can detect, but the text is clearly finished.
          if ((result.complete && stableCount >= 2) || stableCount >= 3) {
            if (result.text.trim().length === 0) {
              throw new Error('AI returned an empty response');
            }
            return { text: result.text, tabId: String(tabId) };
          }
        } else {
          stableCount = 0;
          lastText = result.text;
        }
      }
    } catch (err) {
      // Content script might not be ready yet — log for debugging
      console.warn('check_response failed:', err.message);
    }
  }

  throw new Error(`Timed out waiting for AI response after ${timeout}ms`);
}

async function getFirstAiTabId() {
  if (aiTabs.size === 0) return null;
  return Number([...aiTabs.keys()][0]);
}

/**
 * Returns the user-selected AI tab ID. Requires an explicit, valid
 * selection — does NOT fall back to the first detected tab. This ensures
 * Agent 1 always uses the tab the user intended, never an accidental one.
 * Returns null if no tab has been explicitly selected or the selection
 * is no longer valid (tab closed, no longer an AI chat tab).
 */
async function getActiveAiTabId() {
  if (activeAiTabId != null && aiTabs.has(activeAiTabId)) {
    return activeAiTabId;
  }
  return null;
}

// ── Action execution ─────────────────────────────────────────────────────

async function injectContentScript(tabId) {
  // Try injecting the content script. If it's already injected, executeScript
  // throws — that's fine. But if it fails for any other reason (missing host
  // permissions, restricted page), we need to know.
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
  } catch (err) {
    // If the error is "Cannot inject script into this page" or similar,
    // the content script may already be present (from the manifest's
    // content_scripts). Verify by sending a test message.
    const testResult = await chrome.tabs.sendMessage(tabId, { type: 'check_ready' }).catch(() => null);
    if (!testResult) {
      throw new Error(`Could not inject content script into tab ${tabId}: ${err.message}. Make sure host permissions are granted for this site in chrome://extensions.`);
    }
  }
}

/**
 * Connects to a tab via CDP and returns a session for sending input events.
 * Used for real mouse clicks on cross-origin CAPTCHA iframes and cursor actions.
 */
async function getCdpSession(tabId) {
  if (cdpConnections.has(tabId)) return cdpConnections.get(tabId);
  try {
    const session = await chrome.debugger.attach({ tabId }, '1.3');
    cdpConnections.set(tabId, session);
    return session;
  } catch (err) {
    console.error('[CDP] attach failed for tab', tabId, ':', err.message);
    // Check if the debugger permission is granted
    if (err.message && err.message.includes('permission')) {
      console.error('[CDP] Check that the debugger permission is granted in chrome://extensions');
    }
    return null;
  }
}

async function sendCdpMouseEvent(tabId, x, y, type) {
  const session = await getCdpSession(tabId);
  if (!session) return false;
  try {
    await chrome.debugger.sendCommand(session, 'Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
    });
    return true;
  } catch (err) {
    console.error('[CDP] mouse event failed:', err.message);
    return false;
  }
}

async function cdpClick(tabId, x, y) {
  await sendCdpMouseEvent(tabId, x, y, 'mouseMoved');
  await sendCdpMouseEvent(tabId, x, y, 'mousePressed');
  await new Promise(r => setTimeout(r, 100));
  await sendCdpMouseEvent(tabId, x, y, 'mouseReleased');
}

async function cdpHover(tabId, x, y) {
  await sendCdpMouseEvent(tabId, x, y, 'mouseMoved');
}

async function cdpDrag(tabId, fromX, fromY, toX, toY) {
  await sendCdpMouseEvent(tabId, fromX, fromY, 'mouseMoved');
  await sendCdpMouseEvent(tabId, fromX, fromY, 'mousePressed');
  const steps = 5;
  for (let i = 1; i <= steps; i++) {
    const cx = fromX + ((toX - fromX) * i) / steps;
    const cy = fromY + ((toY - fromY) * i) / steps;
    await sendCdpMouseEvent(tabId, cx, cy, 'mouseMoved');
    await new Promise(r => setTimeout(r, 50));
  }
  await sendCdpMouseEvent(tabId, toX, toY, 'mouseReleased');
}

async function cdpScroll(tabId, x, y, deltaY) {
  const session = await getCdpSession(tabId);
  if (!session) return false;
  try {
    await chrome.debugger.sendCommand(session, 'Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: 0,
      deltaY,
    });
    return true;
  } catch (err) {
    console.error('[CDP] scroll failed:', err.message);
    return false;
  }
}

/**
 * Resolves the bounding rect of a CAPTCHA iframe by evaluating JS in the page.
 */
async function getCaptchaIframeRect(tabId) {
  try {
    const session = await getCdpSession(tabId);
    if (!session) return null;
    // Enable Runtime domain so Runtime.evaluate works reliably
    try {
      await chrome.debugger.sendCommand(session, 'Runtime.enable');
    } catch {
      // Already enabled or not needed — ignore
    }
    const result = await chrome.debugger.sendCommand(session, 'Runtime.evaluate', {
      expression: `
        (function() {
          const selectors = [
            'iframe[src*="recaptcha"]', 'iframe[title*="recaptcha" i]',
            'iframe[src*="hcaptcha"]', 'iframe[title*="hcaptcha" i]',
            'iframe[src*="turnstile"]', 'iframe[title*="turnstile" i]',
          ];
          for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (el) {
              const r = el.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, found: true, selector: sel, iframeWidth: r.width };
            }
          }
          return { found: false };
        })()
      `,
      returnByValue: true,
    });
    return result?.result?.value || null;
  } catch (err) {
    console.error('[CDP] getCaptchaIframeRect failed:', err.message);
    return null;
  }
}

async function executeAction(action, args, _timeout) {
  // Use the explicitly provided tabId, or fall back to the current browsing
  // tab (set by navigate). Only fall back to the AI tab for actions that
  // need it (wait_for_ready on the AI page).
  let tabId;
  if (args.tabId) {
    tabId = Number(args.tabId);
  } else if (targetTabId != null) {
    tabId = targetTabId;
  } else {
    tabId = await getFirstAiTabId();
  }
  if (tabId == null) {
    throw new Error('No target tab for action execution');
  }

  await injectContentScript(tabId);

  // Navigation: open a NEW tab for the target URL instead of navigating the AI tab.
  // This keeps the AI chat tab alive so the conversation is not lost.
  if (action === 'navigate') {
    const newTab = await chrome.tabs.create({ url: args.url, active: false });
    const ready = await waitForPageReady(newTab.id, args.timeout || 15000);
    targetTabId = newTab.id; // Track this as the current browsing tab
    return { ok: true, url: args.url, tabId: String(newTab.id), navigated: true, ready };
  }

  // Search: build a search URL and open it in a new tab (like navigate)
  if (action === 'search') {
    const query = args.query || '';
    const engine = args.engine || 'google';
    const searchUrls = {
      google: 'https://www.google.com/search?q=',
      bing: 'https://www.bing.com/search?q=',
      duckduckgo: 'https://duckduckgo.com/?q=',
    };
    const baseUrl = searchUrls[engine] || searchUrls.google;
    const searchUrl = baseUrl + encodeURIComponent(query);
    const newTab = await chrome.tabs.create({ url: searchUrl, active: false });
    const ready = await waitForPageReady(newTab.id, args.timeout || 15000);
    targetTabId = newTab.id; // Track this as the current browsing tab
    return { ok: true, url: searchUrl, tabId: String(newTab.id), searched: true, query, engine, ready };
  }

  if (action === 'wait_for_ready') {
    const ready = await waitForPageReady(tabId, args.timeout || 15000);
    return { ok: true, ready };
  }

  // Back/forward navigation
  if (action === 'back' || action === 'forward') {
    await chrome.tabs.sendMessage(tabId, { type: 'execute_action', action, args: {} });
    const ready = await waitForPageReady(tabId, args.timeout || 10000);
    return { ok: true, navigated: action, ready };
  }

  // Cursor actions: use CDP for real mouse input (synthetic DOM events
  // don't work reliably across all sites)
  if (action === 'move_cursor' || action === 'click_cursor' || action === 'hover' || action === 'drag_cursor') {
    const x = args.x || 0;
    const y = args.y || 0;
    if (action === 'move_cursor' || action === 'hover') {
      await cdpHover(tabId, x, y);
      return { ok: true, movedTo: { x, y } };
    }
    if (action === 'click_cursor') {
      await cdpClick(tabId, x, y);
      return { ok: true, clickedAt: { x, y } };
    }
    if (action === 'drag_cursor') {
      await cdpDrag(tabId, args.fromX || 0, args.fromY || 0, args.toX || 0, args.toY || 0);
      return { ok: true, dragged: true };
    }
  }

  if (action === 'scroll_cursor') {
    const x = args.x || 0;
    const y = args.y || 0;
    const direction = args.direction || 'down';
    const amount = args.amount || 300;
    const deltaY = direction === 'down' ? -amount : amount;
    await cdpScroll(tabId, x, y, deltaY);
    return { ok: true, scrolledAt: { x, y }, direction, amount };
  }

  const result = await chrome.tabs.sendMessage(tabId, {
    type: 'execute_action',
    action,
    args,
  });

  if (!result || !result.ok) {
    throw new Error(result?.error || `Action ${action} failed`);
  }

  // Content script returns flat objects like { ok: true, url, title, text }
  // Strip the ok flag and return the actual data
  const { ok: _ok, ...data } = result;
  return data;
}

async function waitForPageReady(tabId, timeout) {
  const deadline = Date.now() + (timeout || 15000);
  while (Date.now() < deadline) {
    try {
      const result = await chrome.tabs.sendMessage(tabId, { type: 'check_ready' }).catch(() => null);
      if (result && result.ready) return true;
    } catch {
      // Tab might be navigating — wait a bit
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  // Return false on timeout — do NOT pretend the page is ready
  return false;
}

async function waitForCaptchaResolved(tabId) {
  // AUTO-SOLVE: Use CDP to send real mouse clicks to CAPTCHA iframes.
  // Cross-origin iframes cannot be clicked via synthetic DOM events —
  // CDP input events are the only reliable way.
  const totalDeadline = Date.now() + 90_000; // 90 seconds total
  let attempts = 0;

  // MV3 service workers have a ~30s lifetime. Start a keepalive alarm so
  // the service worker survives the full CAPTCHA solving duration.
  startCaptchaKeepalive();

  // Helper: try to solve via CDP
  async function trySolveViaCdp() {
    attempts++;
    console.log('[Agent2 Debug] CAPTCHA solve attempt', attempts, '— using CDP');

    // Also try content script solve (handles Cloudflare "Just a moment" and
    // same-origin CAPTCHA widgets)
    try {
      const solveResult = await chrome.tabs.sendMessage(tabId, {
        type: 'execute_action',
        action: 'solve_captcha',
        args: {},
      }).catch(() => null);
      console.log('[Agent2 Debug] Content script solve:', solveResult?.action || solveResult?.message || 'no response');
    } catch {
      // Ignore
    }

    // Wait a moment for the content script attempt to work
    await new Promise(r => setTimeout(r, 2000));

    // Check if the content script already solved it (token present)
    try {
      const checkResult = await chrome.tabs.sendMessage(tabId, { type: 'check_captcha' }).catch(() => null);
      if (checkResult && !checkResult.captchaDetected) {
        console.log('[Agent2 Debug] CAPTCHA solved by content script on attempt', attempts);
        return true;
      }
    } catch {
      // Ignore
    }

    // Try CDP: find CAPTCHA iframe and click it with real mouse events
    // Try getCaptchaIframeRect via CDP (works on cross-origin iframes)
    const rect = await getCaptchaIframeRect(tabId);
    if (rect && rect.found) {
      console.log('[Agent2 Debug] Found CAPTCHA iframe at', rect.x, rect.y, 'via', rect.selector);
      // reCAPTCHA/hCaptcha checkboxes are on the LEFT side of the iframe.
      // The iframe is ~300px wide, so checkbox is at approximately left + 30, center-y.
      // getCaptchaIframeRect returns center x/y, so we need the left edge:
      const iframeWidth = rect.iframeWidth || 300;
      const checkboxX = Math.max(10, rect.x - iframeWidth / 2 + 30);
      await cdpClick(tabId, checkboxX, rect.y);
      console.log('[Agent2 Debug] CDP click sent at checkbox position:', checkboxX, rect.y);
      await new Promise(r => setTimeout(r, 4000)); // wait for CAPTCHA to process
    } else {
      // CDP rect not found — try chrome.scripting.executeScript to find iframe
      console.log('[Agent2 Debug] CDP rect not found, trying scripting.executeScript');
      const scriptResult = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const selectors = [
            'iframe[src*="recaptcha"]', 'iframe[title*="recaptcha" i]',
            'iframe[src*="hcaptcha"]', 'iframe[title*="hcaptcha" i]',
            'iframe[src*="turnstile"]', 'iframe[title*="turnstile" i]',
          ];
          for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (el) {
              const r = el.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, found: true, selector: sel, iframeWidth: r.width };
            }
          }
          return { found: false };
        },
      }).catch(() => null);
      const scriptRect = scriptResult?.[0]?.result;
      if (scriptRect && scriptRect.found) {
        console.log('[Agent2 Debug] Found CAPTCHA iframe via executeScript:', scriptRect.x, scriptRect.y);
        const checkboxX = Math.max(10, scriptRect.x - (scriptRect.iframeWidth || 300) / 2 + 30);
        await cdpClick(tabId, checkboxX, scriptRect.y);
        console.log('[Agent2 Debug] CDP click sent at checkbox:', checkboxX, scriptRect.y);
        await new Promise(r => setTimeout(r, 4000));
      } else {
        console.log('[Agent2 Debug] No CAPTCHA iframe found via scripting — Cloudflare challenge?');
        // Cloudflare "Just a moment" is a full-page challenge, not an iframe.
        // Clicking won't help — just wait for auto-resolution.
        await new Promise(r => setTimeout(r, 5000));
      }
    }

    // Check if resolved
    try {
      const result = await chrome.tabs.sendMessage(tabId, { type: 'check_captcha' }).catch(() => null);
      if (result && !result.captchaDetected) {
        console.log('[Agent2 Debug] CAPTCHA auto-resolved on attempt', attempts);
        return true;
      }
      // Also check if the widget is still visible but token is present
      if (result && result.widgetDetected && result.hasToken) {
        console.log('[Agent2 Debug] CAPTCHA token present — treating as solved on attempt', attempts);
        return true;
      }
    } catch {
      // Ignore
    }
    return false;
  }

  // First attempt
  if (await trySolveViaCdp()) {
    stopCaptchaKeepalive();
    return true;
  }

  // If not resolved, wait and try again (Cloudflare can take 5-15s)
  while (Date.now() < totalDeadline) {
    await new Promise(r => setTimeout(r, 5000));
    if (await trySolveViaCdp()) {
      stopCaptchaKeepalive();
      return true;
    }
  }

  // Final check
  try {
    const result = await chrome.tabs.sendMessage(tabId, { type: 'check_captcha' }).catch(() => null);
    if (result && !result.captchaDetected) {
      console.log('[Agent2 Debug] CAPTCHA resolved on final check');
      return true;
    }
  } catch {
    // Ignore
  }

  stopCaptchaKeepalive();
  throw new Error('CAPTCHA resolution timed out after ' + attempts + ' CDP attempts');
}

// ── Event listeners ──────────────────────────────────────────────────────

// Listen for config updates from popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'set_agent_url') {
    saveConfig(msg.url, msg.token || authToken).then(() => {
      setStatus('reconnecting', `Switching to ${msg.url}...`);
      connectToAgent();
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg.type === 'set_auth_token') {
    authToken = msg.token;
    saveConfig(agentUrl, authToken).then(() => {
      connectToAgent();
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg.type === 'reconnect') {
    connectToAgent().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'set_active_ai_tab') {
    if (msg.tabId) {
      const tabId = Number(msg.tabId);
      if (aiTabs.has(tabId)) {
        activeAiTabId = tabId;
        // Persist the selection atomically — await completion before confirming
        // so the selection survives service worker restarts without a race.
        chrome.storage.local.set({ selectedAiTabId: String(tabId) }, () => {
          sendResponse({ ok: true, activeAiTabId: String(tabId) });
        });
      } else {
        sendResponse({ ok: false, error: 'Tab not found among detected AI tabs' });
      }
    } else {
      activeAiTabId = null;
      chrome.storage.local.set({ selectedAiTabId: null }, () => {
        sendResponse({ ok: true, activeAiTabId: null });
      });
    }
    return true;
  }
  if (msg.type === 'rescan_tabs') {
    detectAiTabs().then(() => {
      sendResponse({ ok: true, tabs: [...aiTabs.entries()].map(([tabId, info]) => ({ tabId: String(tabId), ...info })) });
    });
    return true;
  }
  if (msg.type === 'get_status') {
    chrome.storage.local.get(['status', 'detail', 'connected', 'agentUrl']).then((data) => {
      // Include detected tabs and the active AI tab so the popup can show selection
      const tabs = [...aiTabs.entries()].map(([tabId, info]) => ({ tabId: String(tabId), ...info }));
      sendResponse({
        status: data.status || 'unknown',
        detail: data.detail || '',
        connected: data.connected,
        agentUrl: data.agentUrl,
        tabs,
        activeAiTabId: activeAiTabId != null ? String(activeAiTabId) : null,
      });
    });
    return true;
  }
  if (msg.type === 'thinking_update') {
    // Forward AI thinking text to the terminal as a live event
    sendEvent({ type: 'ai_thinking', text: msg.text });
    return false; // No async response needed
  }
  if (msg.type === 'api_config_updated') {
    // Store API config for use by content script / future direct API calls
    const cfg = msg.config;
    if (cfg) {
      chrome.storage.local.set({ apiConfig: cfg });
      console.log('[API Config] Updated:', cfg.provider, cfg.baseUrl ? '(baseUrl set)' : '');
    } else {
      chrome.storage.local.remove('apiConfig');
      console.log('[API Config] Cleared');
    }
    return false;
  }
});

// Restart polling when the service worker wakes up (alarm fired)
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'poll' || alarm.name === 'poll-restart') {
    // If the SW was killed, setInterval was lost. Restart it.
    if (!pollTimer) {
      startPolling();
    }
    pollForRequests();
  } else if (alarm.name === CAPTCHA_KEEPALIVE_ALARM) {
    // Keepalive ping — the alarm itself keeps the service worker alive.
    // No action needed, the alarm event is sufficient.
    console.log('[CDP] Keepalive ping (SW alive)');
  }
});

// Restart on browser startup
chrome.runtime.onStartup.addListener(() => {
  init();
});

// Detect tab changes
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, _tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    await detectAiTabs();
  }
});

chrome.tabs.onRemoved.addListener(async (closedTabId) => {
  // Detach CDP session if any
  if (cdpConnections.has(closedTabId)) {
    try {
      await chrome.debugger.detach({ tabId: closedTabId });
    } catch {
      // Ignore
    }
    cdpConnections.delete(closedTabId);
  }
  // Clear the target tab if the browsing tab was closed
  if (targetTabId === closedTabId) {
    targetTabId = null;
  }
  // Clear the active AI tab if it was closed
  if (activeAiTabId === closedTabId) {
    activeAiTabId = null;
  }
  await detectAiTabs();
});

chrome.tabs.onReplaced.addListener(async () => {
  await detectAiTabs();
});

// ── Initialization ─────────────────────────────────────────────────────────

async function init() {
  const config = await loadConfig();
  agentUrl = config.agentUrl;
  authToken = config.authToken;
  // Load API config if present
  const apiData = await chrome.storage.local.get(['apiConfig']);
  if (apiData.apiConfig) {
    console.log('[API Config] Loaded:', apiData.apiConfig.provider);
  }
  // Restore the persisted AI tab selection (survives service worker restarts)
  const persisted = await chrome.storage.local.get(['selectedAiTabId']);
  if (persisted.selectedAiTabId) {
    const tabId = Number(persisted.selectedAiTabId);
    // Only restore if the tab is still a valid AI tab (detected after detectAiTabs runs)
    activeAiTabId = tabId;
  }
  setStatus('reconnecting', `Connecting to agent at ${agentUrl}...`);
  await connectToAgent();
  await detectAiTabs();
  // After detecting tabs, re-validate the restored selection
  if (activeAiTabId != null && !aiTabs.has(activeAiTabId)) {
    activeAiTabId = null;
    chrome.storage.local.set({ selectedAiTabId: null });
  }
}

init();
