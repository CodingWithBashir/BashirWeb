/**
 * BashirWeb Agent 1 Chrome Extension — Background Service Worker (MV3)
 *
 * Connects to the local Agent 1 service (default http://localhost:8765),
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
let pollInFlight = false;
let reasoningTabId = null;

// Track active AI tabs
let aiTabs = new Map(); // tabId -> { url, title, provider }

// Track the current browsing/target tab (set by navigate action).
// Browser actions (click, fill, inspect, extract) operate on this tab,
// while AI prompts always go to the AI chat tab.
let targetTabId = null;

// Pending requests from Agent 1 that we need to respond to
// requestId -> { type, data, resolve, reject, timer }
const pendingRequests = new Map();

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
    setStatus('disconnected', `Cannot reach Agent 1 at ${agentUrl}`);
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
    setStatus('connected', `Connected to Agent 1 at ${agentUrl}`);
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
  // Fast while the worker is awake. A 30-second alarm wakes a suspended MV3 worker.
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(pollForRequests, POLL_INTERVAL_MS);
  if (chrome.alarms) {
    chrome.alarms.clear('poll', () => {
      chrome.alarms.create('poll', { periodInMinutes: 0.5 });
    });
  }
}

async function pollForRequests() {
  if (pollInFlight) return;
  pollInFlight = true;
  if (!authToken) {
    pollInFlight = false;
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
  } finally {
    pollInFlight = false;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (chrome.alarms) {
    chrome.alarms.clear('poll');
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
        result = await submitPrompt(data.text, data.timeout);
        break;
      case 'execute_action':
        result = await executeAction(data.action, data.args || {}, data.timeout);
        break;
      case 'get_tabs': {
        const selectedId = await getReasoningTabId(false);
        result = {
          ok: true,
          selectedTabId: selectedId == null ? null : String(selectedId),
          tabs: [...aiTabs.entries()].map(([tabId, info]) => ({
            tabId: String(tabId), ...info, selected: tabId === selectedId,
          })),
        };
        break;
      }
      default:
        result = { ok: false, error: `Unknown request type: ${type}` };
    }

    // Send the response back to Agent 1
    await sendResponse(requestId, { ok: true, ...result });
  } catch (error) {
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

async function getReasoningTabId(allowActiveSelection = true) {
  if (reasoningTabId == null && chrome.storage.session) {
    const stored = await chrome.storage.session.get('reasoningTabId');
    if (stored.reasoningTabId != null) reasoningTabId = Number(stored.reasoningTabId);
  }

  if (reasoningTabId != null) {
    try {
      const tab = await chrome.tabs.get(reasoningTabId);
      if (detectProvider(tab.url)) return reasoningTabId;
    } catch {
      // The selected tab may have been closed.
    }
    reasoningTabId = null;
    if (chrome.storage.session) await chrome.storage.session.remove('reasoningTabId');
  }

  if (!allowActiveSelection) return null;
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!activeTab?.id || !detectProvider(activeTab.url)) return null;

  reasoningTabId = activeTab.id;
  if (chrome.storage.session) await chrome.storage.session.set({ reasoningTabId });
  return reasoningTabId;
}

async function selectReasoningTab(tabId) {
  const id = Number(tabId);
  const tab = await chrome.tabs.get(id);
  const provider = detectProvider(tab.url);
  if (!provider) throw new Error('Select an open ChatGPT, DeepSeek, Gemini or Claude tab.');

  reasoningTabId = id;
  if (chrome.storage.session) await chrome.storage.session.set({ reasoningTabId });
  await chrome.tabs.update(id, { active: true });
  return { ok: true, tabId: String(id), provider, title: tab.title || '' };
}

// ── Prompt submission ────────────────────────────────────────────────────

async function submitPrompt(text, timeout) {
  const selectedTabId = await getReasoningTabId(true);
  if (selectedTabId == null) {
    throw new Error('No reasoning AI tab selected. Open ChatGPT/DeepSeek/Gemini/Claude, activate its tab, or select it in the extension popup.');
  }

  await injectContentScript(selectedTabId);
  const ready = await waitForPageReady(selectedTabId, 30_000);
  if (!ready) {
    throw new Error('Selected AI page is not ready. Check sign-in status and chat input availability.');
  }

  const captchaCheck = await chrome.tabs.sendMessage(selectedTabId, { type: 'check_captcha' }).catch(() => null);
  if (captchaCheck?.captchaDetected) {
    await sendEvent({ type: 'captcha_detected', tabId: String(selectedTabId) });
    await waitForCaptchaResolved(selectedTabId);
    await sendEvent({ type: 'captcha_resolved', tabId: String(selectedTabId) });
  }

  const result = await chrome.tabs.sendMessage(selectedTabId, { type: 'submit_prompt', text });
  if (!result?.ok) throw new Error(result?.error || 'Failed to submit prompt to selected AI tab');
  return pollForResponse(selectedTabId, timeout || RESPONSE_TIMEOUT_MS);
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
      if (result && result.text) {
        if (result.text === lastText) {
          stableCount++;
          if (result.complete && stableCount >= 2) {
            // Response is stable and complete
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
    } catch {
      // Content script might not be ready yet
    }
  }

  throw new Error(`Timed out waiting for AI response after ${timeout}ms`);
}

async function getFirstAiTabId() {
  // Legacy name retained for compatibility; never picks an arbitrary AI tab.
  return getReasoningTabId(false);
}

// ── Action execution ─────────────────────────────────────────────────────

async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  } catch (error) {
    throw new Error(`Cannot access this website tab. Grant website access in the BashirWeb popup, then retry. ${error.message}`);
  }
}

async function getTargetTabId() {
  if (targetTabId == null && chrome.storage.session) {
    const stored = await chrome.storage.session.get('targetTabId');
    if (stored.targetTabId != null) targetTabId = Number(stored.targetTabId);
  }
  if (targetTabId == null) return null;
  try {
    await chrome.tabs.get(targetTabId);
    return targetTabId;
  } catch {
    targetTabId = null;
    if (chrome.storage.session) await chrome.storage.session.remove('targetTabId');
    return null;
  }
}

async function waitForTabComplete(tabId, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); }
    catch { throw new Error('Target browser tab was closed during navigation.'); }
    if (tab.status === 'complete') return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function executeAction(action, args, _timeout) {
  // The AI website is never used as a target website.
  if (action === 'navigate') {
    let parsed;
    try { parsed = new URL(String(args.url || '')); }
    catch { throw new Error('navigate requires a valid absolute URL'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Only HTTP and HTTPS navigation is supported.');
    }

    const tab = await chrome.tabs.create({ url: parsed.href, active: false });
    targetTabId = tab.id;
    if (chrome.storage.session) await chrome.storage.session.set({ targetTabId });
    const loaded = await waitForTabComplete(tab.id, args.timeout || 30_000);
    if (!loaded) return { ok: true, url: parsed.href, tabId: String(tab.id), navigated: true, ready: false };

    await injectContentScript(tab.id);
    const ready = await waitForPageReady(tab.id, args.timeout || 15_000);
    return { ok: true, url: parsed.href, tabId: String(tab.id), navigated: true, ready };
  }

  const tabId = args.tabId != null ? Number(args.tabId) : await getTargetTabId();
  if (tabId == null) {
    throw new Error('No target website tab exists. The AI must navigate to a website before inspecting or interacting with it.');
  }

  await injectContentScript(tabId);
  if (action === 'wait_for_ready') {
    const ready = await waitForPageReady(tabId, args.timeout || 15_000);
    return { ok: true, ready };
  }

  const result = await chrome.tabs.sendMessage(tabId, { type: 'execute_action', action, args });
  if (!result?.ok) throw new Error(result?.error || `Action ${action} failed`);
  const { ok: _ok, ...data } = result;
  return { ok: true, ...data };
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
  const deadline = Date.now() + 120_000; // 2 minutes max for manual CAPTCHA
  console.warn('Waiting for manual CAPTCHA resolution...');
  while (Date.now() < deadline) {
    try {
      const result = await chrome.tabs.sendMessage(tabId, { type: 'check_captcha' }).catch(() => null);
      if (result && !result.captchaDetected) {
        return true;
      }
    } catch {
      // Ignore
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('CAPTCHA resolution timed out after 2 minutes');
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
  if (msg.type === 'rescan_tabs') {
    detectAiTabs().then(async () => {
      const selectedId = await getReasoningTabId(false);
      sendResponse({
        ok: true,
        selectedTabId: selectedId == null ? null : String(selectedId),
        tabs: [...aiTabs.entries()].map(([tabId, info]) => ({
          tabId: String(tabId), ...info, selected: tabId === selectedId,
        })),
      });
    });
    return true;
  }
  if (msg.type === 'select_reasoning_tab') {
    selectReasoningTab(msg.tabId)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (msg.type === 'get_status') {
    chrome.storage.local.get(['status', 'detail', 'connected', 'agentUrl']).then((data) => {
      sendResponse({
        status: data.status || 'unknown',
        detail: data.detail || '',
        connected: data.connected,
        agentUrl: data.agentUrl,
      });
    });
    return true;
  }
});

// Restart polling when the service worker wakes up (alarm fired)
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'poll') {
    pollForRequests();
  }
});

// Restart on browser startup
chrome.runtime.onStartup.addListener(() => {
  init();
});

// Detect tab changes
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, _tab) => {
  if (tabId === reasoningTabId && changeInfo.url && !detectProvider(changeInfo.url)) {
    reasoningTabId = null;
    if (chrome.storage.session) await chrome.storage.session.remove('reasoningTabId');
  }
  if (changeInfo.url || changeInfo.status === 'complete') await detectAiTabs();
});

chrome.tabs.onRemoved.addListener(async (closedTabId) => {
  if (targetTabId === closedTabId) {
    targetTabId = null;
    if (chrome.storage.session) await chrome.storage.session.remove('targetTabId');
  }
  if (reasoningTabId === closedTabId) {
    reasoningTabId = null;
    if (chrome.storage.session) await chrome.storage.session.remove('reasoningTabId');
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
  setStatus('reconnecting', `Connecting to Agent 1 at ${agentUrl}...`);
  await connectToAgent();
  await detectAiTabs();
}

init();
