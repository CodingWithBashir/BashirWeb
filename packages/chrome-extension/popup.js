/**
 * BashirWeb Agent 1 Chrome Extension — Popup Script
 *
 * Displays connection status, agent URL + auth token configuration,
 * and detected AI tabs.
 */

const CANDIDATE_URLS = ['http://localhost:8765', 'http://localhost:8766'];
const DEFAULT_URL = CANDIDATE_URLS[0];

const elements = {
  statusBadge: document.getElementById('status-badge'),
  statusText: document.getElementById('status-text'),
  agentUrl: document.getElementById('agent-url'),
  authToken: document.getElementById('auth-token'),
  connectBtn: document.getElementById('connect-btn'),
  tabCount: document.getElementById('tab-count'),
  urlText: document.getElementById('url-text'),
  tabsList: document.getElementById('tabs-list'),
  rescanBtn: document.getElementById('rescan-btn'),
  testBtn: document.getElementById('test-btn'),
  selectedTabInfo: document.getElementById('selected-tab-info'),
  selectedTabName: document.getElementById('selected-tab-name'),
  // API connect area
  apiToggle: document.getElementById('api-toggle'),
  apiConfig: document.getElementById('api-config'),
  apiProvider: document.getElementById('api-provider'),
  apiBaseUrl: document.getElementById('api-base-url'),
  apiKey: document.getElementById('api-key'),
  apiModel: document.getElementById('api-model'),
  apiSave: document.getElementById('api-save'),
  apiClear: document.getElementById('api-clear'),
  apiStatus: document.getElementById('api-status'),
};

// ── Initialize ───────────────────────────────────────────────────────────

async function init() {
  const data = await chrome.storage.local.get(['agentUrl', 'authToken', 'status', 'connected', 'detail']);
  elements.agentUrl.value = data.agentUrl || DEFAULT_URL;
  elements.authToken.value = data.authToken || '';

  // Auto-detect which agent service is running by scanning candidate ports.
  // This means users don't need to manually change the URL when switching
  // between Agent 1 (port 8765) and Agent 2 (port 8766).
  await autoDetectAgent();
  updateStatusUI(data.status || 'unknown', data.detail || '', data.connected);

  // Request current status from background
  chrome.runtime.sendMessage({ type: 'get_status' }, (response) => {
    if (response) {
      updateStatusUI(response.status, response.detail, response.connected);
      if (response.tabs) renderTabs(response.tabs);
    }
  });

  elements.connectBtn.addEventListener('click', connect);
  elements.rescanBtn.addEventListener('click', rescanTabs);
  elements.testBtn.addEventListener('click', testConnection);

  // API connect area
  elements.apiToggle.addEventListener('click', () => {
    const open = elements.apiConfig.style.display !== 'none';
    elements.apiConfig.style.display = open ? 'none' : 'block';
    elements.apiToggle.textContent = open ? 'Configure' : 'Hide';
    if (!open) loadApiConfig();
  });
  elements.apiSave.addEventListener('click', saveApiConfig);
  elements.apiClear.addEventListener('click', clearApiConfig);

  // Restore the selected tab indicator
  chrome.storage.local.get(['selectedAiTabId']).then((data) => {
    if (data.selectedAiTabId) {
      chrome.runtime.sendMessage({ type: 'get_status' }, (response) => {
        if (response?.tabs) {
          const selected = response.tabs.find((t) => String(t.tabId) === String(data.selectedAiTabId));
          if (selected) {
            elements.selectedTabName.textContent = `${selected.provider} — ${selected.title || selected.url}`;
            elements.selectedTabInfo.style.display = 'block';
          }
        }
      });
    }
  });

  // Listen for status updates from background
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'status_update') {
      // Respect the actual connected state — do not always show connected
      const status = msg.connected ? 'connected' : 'disconnected';
      updateStatusUI(status, `${msg.agentUrl || 'Agent 1'}`, msg.connected);
    }
    if (msg.type === 'tabs_update') {
      renderTabs(msg.tabs || []);
    }
  });
}

// ── Auto-detect running agent ───────────────────────────────────────────

async function autoDetectAgent() {
  // Try each candidate URL — the first one that responds to ping wins.
  for (const url of CANDIDATE_URLS) {
    try {
      const res = await fetch(`${url}/v1/extension/ping`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const data = await res.json();
        // Only auto-switch if the stored URL is different from this one
        if (elements.agentUrl.value !== url) {
          elements.agentUrl.value = url;
          updateStatusUI('reconnecting', `Detected agent at ${url}. Connect with token.`, false);
        }
        return; // Found a running service
      }
    } catch {
      // Port not responding — try next candidate
    }
  }
  // No service detected on any port
  updateStatusUI('disconnected', 'No agent service detected. Start Agent 1 or Agent 2 terminal.', false);
}

// ── UI updates ────────────────────────────────────────────────────────────

function updateStatusUI(status, detail, connected) {
  const badge = elements.statusBadge;
  badge.textContent = status.charAt(0).toUpperCase() + status.slice(1);
  badge.className = `status-badge status-${status}`;
  elements.statusText.textContent = detail || status;
  if (connected !== undefined) {
    elements.urlText.textContent = elements.agentUrl.value;
  }
}

async function renderTabs(tabs) {
  elements.tabCount.textContent = String(tabs.length);
  if (tabs.length === 0) {
    elements.tabsList.innerHTML = '<p class="empty-state">No AI chat tabs detected. Open ChatGPT, DeepSeek, Gemini, or Claude.</p>';
    elements.selectedTabInfo.style.display = 'none';
    return;
  }

  // Get the currently selected tab from storage
  const stored = await chrome.storage.local.get(['selectedAiTabId']);
  const selectedId = stored.selectedAiTabId;

  // Update the selected tab indicator
  if (selectedId) {
    const selected = tabs.find((t) => String(t.tabId) === String(selectedId));
    if (selected) {
      elements.selectedTabName.textContent = `${selected.provider} — ${selected.title || selected.url}`;
      elements.selectedTabInfo.style.display = 'block';
    } else {
      elements.selectedTabInfo.style.display = 'none';
    }
  } else {
    elements.selectedTabInfo.style.display = 'none';
  }

  elements.tabsList.innerHTML = tabs.map((t) => {
    const isSelected = String(t.tabId) === String(selectedId);
    return `
    <div class="tab-item ${isSelected ? 'tab-selected' : ''}">
      <div class="tab-header">
        <span class="tab-provider provider-${t.provider}">${t.provider}</span>
        ${isSelected ? '<span class="tab-badge">✓ Active</span>' : ''}
      </div>
      <div class="tab-title">${escapeHtml(t.title || t.url)}</div>
      <button class="btn btn-small use-tab-btn" data-tab-id="${t.tabId}">Use</button>
    </div>
  `;
  }).join('');

  // Attach click handlers to Use buttons
  elements.tabsList.querySelectorAll('.use-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tabId));
  });
}

async function selectTab(tabId) {
  if (!tabId) return;

  // Send the message to the background and WAIT for confirmation before
  // updating the UI. This prevents a race where the popup shows a selection
  // that the background rejected (e.g. tab not found among detected AI tabs).
  const confirmed = await new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'set_active_ai_tab', tabId }, (response) => {
      resolve(response?.ok === true);
    });
  });

  if (!confirmed) {
    // Selection was rejected — don't save to storage, don't update UI
    console.error('Failed to set active AI tab:', tabId);
    return;
  }

  // Only save to storage and update the UI after confirmation
  await chrome.storage.local.set({ selectedAiTabId: tabId });

  // Re-render to show the confirmed selection
  chrome.runtime.sendMessage({ type: 'get_status' }, (response) => {
    if (response?.tabs) renderTabs(response.tabs);
  });
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ── Actions ──────────────────────────────────────────────────────────────

async function connect() {
  let url = elements.agentUrl.value.trim() || DEFAULT_URL;
  const token = elements.authToken.value.trim();

  elements.connectBtn.disabled = true;
  elements.connectBtn.textContent = 'Connecting...';
  updateStatusUI('reconnecting', `Connecting to ${url}...`, false);

  // If the entered URL doesn't respond, try the other candidate port
  try {
    const testRes = await fetch(`${url}/v1/extension/ping`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!testRes.ok) {
      const otherUrl = CANDIDATE_URLS.find((u) => u !== url);
      if (otherUrl) {
        try {
          const otherRes = await fetch(`${otherUrl}/v1/extension/ping`, {
            signal: AbortSignal.timeout(2000),
          });
          if (otherRes.ok) {
            url = otherUrl;
            elements.agentUrl.value = otherUrl;
            updateStatusUI('reconnecting', `Switched to ${otherUrl}`, false);
          }
        } catch { /* keep original url */ }
      }
    }
  } catch {
    // Original URL not reachable — try the other candidate
    const otherUrl = CANDIDATE_URLS.find((u) => u !== url);
    if (otherUrl) {
      try {
        const otherRes = await fetch(`${otherUrl}/v1/extension/ping`, {
          signal: AbortSignal.timeout(2000),
        });
        if (otherRes.ok) {
          url = otherUrl;
          elements.agentUrl.value = otherUrl;
          updateStatusUI('reconnecting', `Switched to ${otherUrl}`, false);
        }
      } catch { /* keep original url */ }
    }
  }

  try {
    // Set the auth token first and await its confirmation before connecting.
    // Sending both messages without awaiting can cause set_agent_url to
    // trigger connectToAgent before the token is stored, causing auth failure.
    if (token) {
      await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'set_auth_token', token }, () => resolve());
      });
    }
    // Then set the URL and connect
    await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'set_agent_url', url, token }, (response) => {
        if (response?.ok) {
          setTimeout(() => {
            elements.connectBtn.disabled = false;
            elements.connectBtn.textContent = 'Connect';
          }, 2000);
        } else {
          elements.connectBtn.disabled = false;
          elements.connectBtn.textContent = 'Connect';
          updateStatusUI('disconnected', 'Failed to send connection request', false);
        }
        resolve();
      });
    });
  } catch (error) {
    elements.connectBtn.disabled = false;
    elements.connectBtn.textContent = 'Connect';
    updateStatusUI('disconnected', error.message, false);
  }
}

async function rescanTabs() {
  chrome.runtime.sendMessage({ type: 'rescan_tabs' }, (response) => {
    if (response?.tabs) renderTabs(response.tabs);
  });
}

async function testConnection() {
  elements.testBtn.disabled = true;
  elements.testBtn.textContent = 'Testing...';
  const url = elements.agentUrl.value.trim() || DEFAULT_URL;
  const token = elements.authToken.value.trim();
  const authHeader = token ? { 'Authorization': `Bearer ${token}` } : {};
  try {

    const res = await fetch(`${url}/v1/extension/ping`);
    if (res.ok) {
      const data = await res.json();
      if (data.authRequired && !token) {
        updateStatusUI('disconnected', 'Agent requires authentication. Enter the token in the field above.', false);
      } else {
        // Test authenticated endpoint — use /v1/status which does NOT
        // consume pending requests (poll would drain the request inbox)
        const authRes = await fetch(`${url}/v1/status`, {
          method: 'GET',
          headers: authHeader,
        });
        if (authRes.ok) {
          updateStatusUI('connected', `Agent reachable at ${url}`, true);
        } else if (authRes.status === 401) {
          updateStatusUI('disconnected', 'Authentication failed. Check the token.', false);
        } else {
          updateStatusUI('disconnected', `HTTP ${authRes.status}`, false);
        }
      }
    } else {
      updateStatusUI('disconnected', `HTTP ${res.status}`, false);
    }
  } catch (error) {
    updateStatusUI('disconnected', `Cannot reach ${url}: ${error.message}`, false);
  } finally {
    elements.testBtn.disabled = false;
    elements.testBtn.textContent = 'Test Connection';
  }
}

// ── Listen for messages from background ───────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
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

// ── API Connect ──────────────────────────────────────────────────────────

const API_PROVIDER_DEFAULTS = {
  openai:    { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4' },
  deepseek:  { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-20241022' },
  google:    { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash' },
  ollama:    { baseUrl: 'http://localhost:11434/v1', model: 'llama3.1' },
  custom:    { baseUrl: '', model: '' },
};

async function loadApiConfig() {
  const data = await chrome.storage.local.get(['apiConfig']);
  const cfg = data.apiConfig || {};
  elements.apiProvider.value = cfg.provider || '';
  elements.apiBaseUrl.value = cfg.baseUrl || '';
  elements.apiKey.value = cfg.apiKey || '';
  elements.apiModel.value = cfg.model || '';

  // Auto-fill defaults when provider changes
  elements.apiProvider.addEventListener('change', () => {
    const prov = elements.apiProvider.value;
    if (API_PROVIDER_DEFAULTS[prov]) {
      const defaults = API_PROVIDER_DEFAULTS[prov];
      if (!elements.apiBaseUrl.value || elements.apiBaseUrl.value === '') {
        elements.apiBaseUrl.value = defaults.baseUrl;
      }
      if (!elements.apiModel.value) {
        elements.apiModel.value = defaults.model;
      }
    }
  }, { once: false });

  if (cfg.provider && elements.apiStatus) {
    elements.apiStatus.textContent = `Loaded: ${cfg.provider}`;
    elements.apiStatus.className = 'api-status api-status-ok';
  }
}

async function saveApiConfig() {
  const provider = elements.apiProvider.value;
  const baseUrl = elements.apiBaseUrl.value.trim();
  const apiKey = elements.apiKey.value.trim();
  const model = elements.apiModel.value.trim();

  if (!provider) {
    elements.apiStatus.textContent = 'Please select a provider.';
    elements.apiStatus.className = 'api-status api-status-error';
    return;
  }
  if (!baseUrl) {
    elements.apiStatus.textContent = 'API base URL is required.';
    elements.apiStatus.className = 'api-status api-status-error';
    return;
  }

  const cfg = { provider, baseUrl, apiKey, model, savedAt: Date.now() };
  await chrome.storage.local.set({ apiConfig: cfg });

  // Notify background that API config changed
  chrome.runtime.sendMessage({ type: 'api_config_updated', config: cfg }, () => {});

  elements.apiStatus.textContent = `Saved ${provider} API config.`;
  elements.apiStatus.className = 'api-status api-status-ok';

  // Auto-fill defaults for next time
  if (API_PROVIDER_DEFAULTS[provider]) {
    elements.apiBaseUrl.value = baseUrl || API_PROVIDER_DEFAULTS[provider].baseUrl;
    elements.apiModel.value = model || API_PROVIDER_DEFAULTS[provider].model;
  }
}

async function clearApiConfig() {
  await chrome.storage.local.remove(['apiConfig']);
  elements.apiProvider.value = '';
  elements.apiBaseUrl.value = '';
  elements.apiKey.value = '';
  elements.apiModel.value = '';
  elements.apiStatus.textContent = 'API config cleared.';
  elements.apiStatus.className = 'api-status api-status-info';

  chrome.runtime.sendMessage({ type: 'api_config_updated', config: null }, () => {});
}

init();
