/**
 * BashirWeb Agent 1 Chrome Extension — Popup Script
 *
 * Displays connection status, agent URL + auth token configuration,
 * and detected AI tabs.
 */

const DEFAULT_URL = 'http://localhost:8765';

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
  grantSitesBtn: document.getElementById('grant-sites-btn'),
  reasoningTab: document.getElementById('reasoning-tab'),
};

// ── Initialize ───────────────────────────────────────────────────────────

async function init() {
  const data = await chrome.storage.local.get(['agentUrl', 'authToken', 'status', 'connected', 'detail']);
  elements.agentUrl.value = data.agentUrl || DEFAULT_URL;
  elements.authToken.value = data.authToken || '';
  updateStatusUI(data.status || 'unknown', data.detail || '', data.connected);

  // Request current status from background
  chrome.runtime.sendMessage({ type: 'get_status' }, (response) => {
    if (response) {
      updateStatusUI(response.status, response.detail, response.connected);
      if (response.tabs) renderTabs(response.tabs, response.selectedTabId);
    }
  });

  elements.connectBtn.addEventListener('click', connect);
  elements.rescanBtn.addEventListener('click', rescanTabs);
  elements.testBtn.addEventListener('click', testConnection);
  elements.grantSitesBtn.addEventListener('click', grantWebsiteAccess);
  elements.tabsList.addEventListener('click', selectReasoningTab);
  rescanTabs();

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

function renderTabs(tabs, selectedTabId = null) {
  elements.tabCount.textContent = String(tabs.length);
  const selectedTab = tabs.find((tab) => tab.selected ||
    (selectedTabId != null && String(tab.tabId) === String(selectedTabId)));
  elements.reasoningTab.textContent = selectedTab
    ? `${selectedTab.provider} — ${selectedTab.title || 'Selected'}`
    : 'Not selected';

  if (tabs.length === 0) {
    elements.tabsList.innerHTML = '<p class="empty-state">No supported AI tabs detected. Open ChatGPT, DeepSeek, Gemini or Claude.</p>';
    return;
  }

  elements.tabsList.innerHTML = tabs.map((tab) => {
    const selected = Boolean(tab.selected) ||
      (selectedTabId != null && String(tab.tabId) === String(selectedTabId));
    return `
      <div class="tab-item">
        <div class="tab-header">
          <span class="tab-provider provider-${escapeHtml(tab.provider)}">${escapeHtml(tab.provider)}</span>
          <button class="btn btn-secondary" data-select-tab="${escapeHtml(String(tab.tabId))}" ${selected ? 'disabled' : ''}>
            ${selected ? 'Selected' : 'Use this AI'}
          </button>
        </div>
        <div class="tab-title">${escapeHtml(tab.title || tab.url)}</div>
      </div>`;
  }).join('');
}

async function selectReasoningTab(event) {
  const button = event.target.closest('[data-select-tab]');
  if (!button) return;
  button.disabled = true;
  chrome.runtime.sendMessage(
    { type: 'select_reasoning_tab', tabId: button.getAttribute('data-select-tab') },
    (response) => {
      if (response?.ok) rescanTabs();
      else {
        button.disabled = false;
        updateStatusUI('disconnected', response?.error || 'Could not select AI tab', false);
      }
    }
  );
}

async function grantWebsiteAccess() {
  elements.grantSitesBtn.disabled = true;
  try {
    const granted = await chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] });
    const connection = await chrome.storage.local.get(['status', 'connected']);
    updateStatusUI(
      connection.status || 'unknown',
      granted ? 'Website access granted. Agent 1 can now execute browser actions on HTTP/HTTPS sites.' : 'Website access was not granted.',
      connection.connected
    );
  } catch (error) {
    updateStatusUI('disconnected', `Could not request website access: ${error.message}`, false);
  } finally {
    elements.grantSitesBtn.disabled = false;
  }
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ── Actions ──────────────────────────────────────────────────────────────

async function connect() {
  const url = elements.agentUrl.value.trim() || DEFAULT_URL;
  const token = elements.authToken.value.trim();
  if (!token) {
    updateStatusUI('disconnected', 'Paste the 10-character token printed by Agent 1.', false);
    return;
  }

  elements.connectBtn.disabled = true;
  elements.connectBtn.textContent = 'Connecting...';
  updateStatusUI('reconnecting', `Validating token with ${url}...`, false);

  chrome.runtime.sendMessage({ type: 'set_agent_url', url, token }, (response) => {
    elements.connectBtn.disabled = false;
    elements.connectBtn.textContent = 'Connect';
    if (!response?.ok) {
      updateStatusUI('disconnected', response?.error || 'Could not start connection.', false);
    }
  });
}

async function rescanTabs() {
  chrome.runtime.sendMessage({ type: 'rescan_tabs' }, (response) => {
    if (response?.tabs) renderTabs(response.tabs, response.selectedTabId);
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
        updateStatusUI('disconnected', 'Agent 1 requires authentication. Enter the token in the field above.', false);
      } else {
        // Test authenticated endpoint — use /v1/status which does NOT
        // consume pending requests (poll would drain the request inbox)
        const authRes = await fetch(`${url}/v1/status`, {
          method: 'GET',
          headers: authHeader,
        });
        if (authRes.ok) {
          updateStatusUI('connected', `Agent 1 reachable at ${url}`, true);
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

init();
