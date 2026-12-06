/**
 * BashirWeb Agent 1 Chrome Extension — Background Service Worker (MV3)
 *
 * Connects to the local Agent 1 service (default http://localhost:8765),
 * detects AI chat tabs (ChatGPT, DeepSeek, Gemini, Claude), submits
 * prompts through the chat website, reads completed responses, and sends
 * them back to Agent 1. Also relays browser action commands from Agent 1
 * to content scripts in the appropriate tabs.
 *
 * Communication protocol (WebSocket or polling over HTTP):
 *   Agent 1 -> Extension:
 *     { type: 'submit_prompt', requestId, text }
 *     { type: 'execute_action', requestId, action, args }
 *     { type: 'navigate', requestId, url }
 *     { type: 'get_page_info', requestId }
 *     { type: 'get_tabs' }
 *
 *   Extension -> Agent 1:
 *     { type: 'response', requestId, data }
 *     { type: 'error', requestId, message }
 *     { type: 'status', status: 'connected'|'disconnected'|'reconnecting' }
 *     { type: 'tab_detected', tabId, url, title, provider }
 *     { type: 'chatgpt_response', requestId, text, tabId }
 *     { type: 'action_result', requestId, ok, result, error }
 */

const DEFAULT_AGENT_URL = 'http://localhost:8765';
const CONNECT_INTERVAL_MS = 3000;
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
  for (const [name, pattern] of Object.entries(PROVIDER_PATTERNS)) {
    if (pattern.test(url)) return name;
  }
  return null;
}

// ── Connection state ──────────────────────────────────────────────────────

let agentUrl = DEFAULT_AGENT_URL;
let connected = false;
let connecting = false;
let pollTimer = null;
let connectTimer = null;
let pendingRequests = new Map(); // requestId -> { resolve, reject, timer }

// Track active AI tabs
let aiTabs = new Map(); // tabId -> { url, title, provider }

// ── Storage helpers ───────────────────────────────────────────────────────

async function loadConfig() {
  const data = await chrome.storage.local.get(['agentUrl']);
  return data.agentUrl || DEFAULT_AGENT_URL;
}

async function saveConfig(url) {
  agentUrl = url;
  await chrome.storage.local.set({ agentUrl: url });
}

// ── Status notifications ──────────────────────────────────────────────────

function setStatus(status, detail) {
  connected = status === 'connected';
  connecting = status === 'reconnecting';
  chrome.storage.local.set({ status, detail: detail || '', connected });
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

function notifyAgent(payload) {
  fetch(`${agentUrl}/v1/extension/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).catch(() => {
    // If the notification fails, the polling loop will detect the disconnect.
  });
}

// ── Agent 1 connection ───────────────────────────────────────────────────

async function connectToAgent() {
  if (connecting) return;
  connecting = true;
  try {
    const res = await fetch(`${agentUrl}/v1/extension/ping`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    agentUrl = data.agentUrl || agentUrl;
    await saveConfig(agentUrl);
    setStatus('connected', `Connected to Agent 1 at ${agentUrl}`);
    // Send tab list after connecting
    await sendTabList();
  } catch (error) {
    setStatus('disconnected', `Cannot reach Agent 1 at ${agentUrl}: ${error.message}`);
  } finally {
    connecting = false;
  }
}

function scheduleReconnect() {
  if (connectTimer) clearTimeout(connectTimer);
  connectTimer = setTimeout(() => {
    connectToAgent();
  }, CONNECT_INTERVAL_MS);
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  // Regular health check
  pollTimer = setInterval(async () => {
    try {
      const res = await fetch(`${agentUrl}/v1/extension/ping`, { method: 'GET' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (!connected) {
        setStatus('connected', 'Reconnected to Agent 1');
        await sendTabList();
      }
    } catch {
      setStatus('disconnected', 'Connection lost — reconnecting...');
    }
  }, CONNECT_INTERVAL_MS);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

// ── Request/response protocol ─────────────────────────────────────────────

function sendRequest(payload) {
  return new Promise((resolve, reject) => {
    const requestId = payload.requestId || `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error(`Request ${requestId} timed out after ${RESPONSE_TIMEOUT_MS}ms`));
    }, RESPONSE_TIMEOUT_MS);

    pendingRequests.set(requestId, { resolve, reject, timer });

    fetch(`${agentUrl}/v1/extension/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, requestId }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
        // Agent 1 responds synchronously for simple requests
        const data = await res.json();
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        resolve(data);
      })
      .catch((error) => {
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        reject(error);
      });
  });
}

// Handle responses from Agent 1 arriving via the polling mechanism
async function checkForAgentResponses() {
  try {
    const res = await fetch(`${agentUrl}/v1/extension/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!res.ok) return;
    const data = await res.json();
    const responses = data.responses || [];
    for (const resp of responses) {
      const pending = pendingRequests.get(resp.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingRequests.delete(resp.requestId);
        if (resp.error) pending.reject(new Error(resp.error));
        else pending.resolve(resp.data);
      }
    }
  } catch {
    // Ignore — connection state is tracked by health check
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
        // New AI tab detected
        notifyAgent({
          type: 'tab_detected',
          tabId: String(tab.id),
          url: tab.url,
          title: tab.title || '',
          provider,
        });
      }
    }
  }

  // Report removed tabs
  for (const [tabId] of aiTabs) {
    if (!currentAiTabs.has(tabId)) {
      notifyAgent({ type: 'tab_closed', tabId: String(tabId) });
    }
  }

  aiTabs = currentAiTabs;
  await sendTabList();
}

async function sendTabList() {
  await sendRequest({
    type: 'tab_list',
    tabs: [...aiTabs.entries()].map(([tabId, info]) => ({
      tabId: String(tabId),
      ...info,
    })),
  }).catch(() => {});
}

// ── Prompt submission ────────────────────────────────────────────────────

async function submitPrompt(requestId, text, tabId) {
  // Inject content script if not present, then send the prompt
  const targetTabId = tabId ? Number(tabId) : await getFirstAiTabId();
  if (targetTabId == null) {
    throw new Error('No AI chat tab found. Open ChatGPT, DeepSeek, Gemini, or Claude.');
  }

  // Ensure content script is injected
  await injectContentScript(targetTabId);

  // Send the prompt to the content script
  const result = await chrome.tabs.sendMessage(targetTabId, {
    type: 'submit_prompt',
    text,
  });

  if (!result || !result.ok) {
    throw new Error(result?.error || 'Failed to submit prompt to chat tab');
  }

  // Now poll for the response
  return pollForResponse(requestId, targetTabId);
}

async function pollForResponse(requestId, tabId) {
  const startTime = Date.now();

  while (Date.now() - startTime < RESPONSE_TIMEOUT_MS) {
    await new Promise((r) => setTimeout(r, RESPONSE_POLL_INTERVAL_MS));

    // Check if tab is still alive
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab) throw new Error('Tab was closed');
    } catch {
      throw new Error('Chat tab was closed before response was received');
    }

    // Ask content script to check for response
    try {
      const result = await chrome.tabs.sendMessage(tabId, {
        type: 'check_response',
      });
      if (result && result.complete && result.text) {
        notifyAgent({
          type: 'chatgpt_response',
          requestId,
          text: result.text,
          tabId: String(tabId),
        });
        return { ok: true, text: result.text, tabId: String(tabId) };
      }
    } catch {
      // Content script might not be ready yet
    }
  }

  throw new Error(`Timed out waiting for AI response after ${RESPONSE_TIMEOUT_MS}ms`);
}

async function getFirstAiTabId() {
  if (aiTabs.size === 0) return null;
  return Number([...aiTabs.keys()][0]);
}

// ── Action execution ─────────────────────────────────────────────────────

async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
  } catch {
    // Content script may already be injected — ignore
  }
}

async function executeAction(requestId, action, args) {
  const tabId = args.tabId ? Number(args.tabId) : await getFirstAiTabId();
  if (tabId == null) {
    throw new Error('No target tab for action execution');
  }

  await injectContentScript(tabId);

  const result = await chrome.tabs.sendMessage(tabId, {
    type: 'execute_action',
    action,
    args,
  });

  if (!result || !result.ok) {
    throw new Error(result?.error || `Action ${action} failed`);
  }

  return result.result;
}

async function navigateTo(requestId, url) {
  const tabId = await getFirstAiTabId();
  if (tabId == null) {
    throw new Error('No tab to navigate');
  }
  await chrome.tabs.update(tabId, { url });
  return { ok: true, url, tabId: String(tabId) };
}

async function getPageInfo(requestId) {
  const tabId = await getFirstAiTabId();
  if (tabId == null) {
    throw new Error('No tab available');
  }
  await injectContentScript(tabId);
  const result = await chrome.tabs.sendMessage(tabId, { type: 'get_page_info' });
  return result;
}

// ── Message router (from Agent 1) ─────────────────────────────────────────

async function handleAgentMessage(msg) {
  const { type, requestId, text, action, args, url } = msg;

  try {
    switch (type) {
      case 'ping':
        return { ok: true, agentUrl };

      case 'submit_prompt':
        return await submitPrompt(requestId, text, msg.tabId);

      case 'execute_action':
        return await executeAction(requestId, action, args || {});

      case 'navigate':
        return await navigateTo(requestId, url);

      case 'get_page_info':
        return await getPageInfo(requestId);

      case 'get_tabs':
        return { ok: true, tabs: [...aiTabs.entries()].map(([tabId, info]) => ({ tabId: String(tabId), ...info })) };

      case 'check_responses':
        await checkForAgentResponses();
        return { ok: true };

      default:
        throw new Error(`Unknown message type: ${type}`);
    }
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

// ── Event listeners ──────────────────────────────────────────────────────

// Listen for messages from Agent 1 (sent via the polling endpoint)
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'agent_request') {
    handleAgentMessage(msg.request).then(sendResponse);
    return true; // async response
  }
});

// Detect tab changes
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    await detectAiTabs();
  }
});

chrome.tabs.onRemoved.addListener(async () => {
  await detectAiTabs();
});

chrome.tabs.onReplaced.addListener(async () => {
  await detectAiTabs();
});

// Listen for config updates from popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'set_agent_url') {
    saveConfig(msg.url).then(() => {
      setStatus('reconnecting', `Switching to ${msg.url}...`);
      connectToAgent();
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg.type === 'reconnect') {
    connectToAgent().then(() => sendResponse({ ok: true }));
    return true;
  }
});

// ── Initialization ─────────────────────────────────────────────────────────

async function init() {
  agentUrl = await loadConfig();
  setStatus('reconnecting', `Connecting to Agent 1 at ${agentUrl}...`);
  await connectToAgent();
  await detectAiTabs();
}

// Service worker startup
init();
