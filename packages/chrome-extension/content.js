/**
 * BashirWeb Agent 1 Chrome Extension — Content Script
 *
 * Runs inside AI chat pages (ChatGPT, DeepSeek, Gemini, Claude). Handles:
 * - Submitting prompts through the chat input
 * - Detecting when a response is complete
 * - Extracting the response text
 * - Executing browser actions (navigate, click, fill, extract)
 *
 * Communicates with the background service worker via chrome.runtime messages.
 */

(function () {
  'use strict';

  // Avoid duplicate injection
  if (window.__bashirweb_content_injected) return;
  window.__bashirweb_content_injected = true;

  // ── Response detection state ────────────────────────────────────────────

  let lastResponseText = '';
  let responseComplete = false;
  let responseStartTime = 0;
  let responseObserver = null;
  let currentSubmitText = '';

  // ── Provider-specific selectors ─────────────────────────────────────────

  const PROVIDER_SELECTORS = {
    chatgpt: {
      input: [
        'textarea#prompt-textarea',
        'textarea[data-id]',
        'div[contenteditable="true"]',
        'textarea',
      ],
      sendButton: [
        'button[data-testid="send-button"]',
        'button[type="submit"]',
        'button:has(svg[data-testid="plus-icon"])',
      ],
      responseContainer: [
        'div[data-message-author-role="assistant"]',
        'div.markdown',
        'main .prose',
      ],
      responseText: [
        'div[data-message-author-role="assistant"]',
        'div.markdown',
        'main .prose',
      ],
    },
    deepseek: {
      input: [
        'textarea',
        'div[contenteditable="true"]',
      ],
      sendButton: [
        'button[type="submit"]',
        'button[data-testid="send-button"]',
      ],
      responseContainer: [
        'div.ds-markdown',
        'div.message-content',
      ],
      responseText: [
        'div.ds-markdown',
        'div.message-content',
      ],
    },
    gemini: {
      input: [
        'textarea[aria-label]',
        'textarea',
        'div[contenteditable="true"]',
      ],
      sendButton: [
        'button[aria-label*="Send"]',
        'button[type="submit"]',
        'button.send-button',
      ],
      responseContainer: [
        'div.conversation-container',
        'div.message-content',
      ],
      responseText: [
        'div.conversation-container',
        'div.message-content',
      ],
    },
    claude: {
      input: [
        'textarea[aria-label*="Message"]',
        'textarea',
        'div[contenteditable="true"]',
      ],
      sendButton: [
        'button[aria-label*="Send"]',
        'button[type="submit"]',
        'button.ant-btn-primary',
      ],
      responseContainer: [
        'div.ant-message',
        'div[data-testid="message-content"]',
      ],
      responseText: [
        'div.ant-message',
        'div[data-testid="message-content"]',
      ],
    },
  };

  function detectProvider() {
    const url = window.location.hostname;
    if (url.includes('chatgpt.com') || url.includes('chat.openai.com')) return 'chatgpt';
    if (url.includes('chat.deepseek.com')) return 'deepseek';
    if (url.includes('gemini.google.com')) return 'gemini';
    if (url.includes('claude.ai')) return 'claude';
    return null;
  }

  const provider = detectProvider();
  const selectors = provider ? PROVIDER_SELECTORS[provider] : null;

  // ── DOM helpers ─────────────────────────────────────────────────────────

  function findFirst(selectors) {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findAll(selectors) {
    const results = [];
    for (const sel of selectors) {
      document.querySelectorAll(sel).forEach((el) => results.push(el));
    }
    return results;
  }

  function getTextContent(el) {
    if (!el) return '';
    // Prefer innerText (rendered text) over textContent
    return (el.innerText || el.textContent || '').trim();
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ── Prompt submission ──────────────────────────────────────────────────

  async function submitPrompt(text) {
    if (!selectors) throw new Error('Not an AI chat page');

    const inputEl = findFirst(selectors.input);
    if (!inputEl) throw new Error('Could not find chat input field');

    currentSubmitText = text;
    responseComplete = false;
    responseStartTime = Date.now();
    lastResponseText = '';

    // Focus and type the prompt
    inputEl.focus();

    // Try different input methods: textarea, contenteditable, etc.
    if (inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT') {
      // Use native setter to trigger React/Vue reactivity
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        inputEl.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
        'value',
      ).set;
      nativeInputValueSetter.call(inputEl, text);
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      // Contenteditable element
      inputEl.textContent = text;
      inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    }

    await sleep(300);

    // Click the send button
    const sendBtn = findFirst(selectors.sendButton);
    if (sendBtn) {
      sendBtn.click();
    } else {
      // Fallback: press Enter
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    }

    // Start observing for response
    startResponseObserver();

    return { ok: true, submitted: true };
  }

  // ── Response detection ──────────────────────────────────────────────────

  function startResponseObserver() {
    if (responseObserver) {
      responseObserver.disconnect();
    }

    // Observe the response container for changes
    const container = findFirst(selectors ? selectors.responseContainer : []);
    if (container) {
      responseObserver = new MutationObserver(() => {
        checkResponseComplete();
      });
      responseObserver.observe(container, { childList: true, subtree: true, characterData: true });
    }

    // Also poll periodically as a fallback
    const pollInterval = setInterval(() => {
      checkResponseComplete();
      if (responseComplete) {
        clearInterval(pollInterval);
        if (responseObserver) {
          responseObserver.disconnect();
          responseObserver = null;
        }
      }
    }, 1000);
  }

  function checkResponseComplete() {
    if (!selectors) return;

    // Get all response containers
    const responseEls = findAll(selectors.responseText);
    if (responseEls.length === 0) return;

    // Get the last response
    const lastResponse = responseEls[responseEls.length - 1];
    const text = getTextContent(lastResponse);

    if (!text) return;

    // Response is complete if:
    // 1. The text is non-empty and different from what we submitted
    // 2. The text hasn't changed in the last 2 seconds (generation stopped)
    if (text === currentSubmitText) return;

    lastResponseText = text;

    // Check if text has stabilized (no changes for 2 seconds)
    if (!responseComplete && text.length > 0) {
      if (lastResponseText === text) {
        // Check if the stop/regenerate button is gone or disabled
        const hasStopButton = document.querySelector('button[aria-label*="Stop"], button[data-testid*="stop"]');
        if (!hasStopButton || hasStopButton.disabled) {
          responseComplete = true;
        }
      }
    }

    // Also consider it complete if we've been waiting long enough and text is substantial
    if (!responseComplete && text.length > 50 && Date.now() - responseStartTime > 15000) {
      // Check for typing indicator absence
      const typingIndicator = document.querySelector('[class*="typing"], [class*="cursor"], [data-testid*="loading"]');
      if (!typingIndicator) {
        responseComplete = true;
      }
    }
  }

  function getResponse() {
    if (!selectors) return { complete: false, text: '' };

    const responseEls = findAll(selectors.responseText);
    if (responseEls.length === 0) return { complete: false, text: '' };

    const lastResponse = responseEls[responseEls.length - 1];
    const text = getTextContent(lastResponse);

    return {
      complete: responseComplete && text.length > 0,
      text,
    };
  }

  // ── Browser actions ─────────────────────────────────────────────────────

  async function executeAction(action, args) {
    switch (action) {
      case 'navigate':
        window.location.href = args.url;
        return { ok: true, url: args.url };

      case 'get_url':
        return { ok: true, url: window.location.href };

      case 'get_title':
        return { ok: true, title: document.title };

      case 'get_page_info':
        return getPageInfo();

      case 'extract_text':
        return { ok: true, text: document.body.innerText };

      case 'extract_html':
        return { ok: true, html: document.documentElement.outerHTML };

      case 'extract_markdown':
        return { ok: true, markdown: textToMarkdown(document.body) };

      case 'click': {
        const selector = args.selector;
        const el = document.querySelector(selector);
        if (!el) return { ok: false, error: `Element not found: ${selector}` };
        el.click();
        return { ok: true };
      }

      case 'fill': {
        const selector = args.selector;
        const value = args.value;
        const el = document.querySelector(selector);
        if (!el) return { ok: false, error: `Element not found: ${selector}` };
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
          const nativeSetter = Object.getOwnPropertyDescriptor(
            el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
            'value',
          ).set;
          nativeSetter.call(el, value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          el.textContent = value;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
        }
        return { ok: true };
      }

      case 'wait':
        await sleep(args.ms || 1000);
        return { ok: true };

      case 'evaluate': {
        // Execute JS in page context
        const result = await evaluateInPage(args.script);
        return { ok: true, result };
      }

      default:
        return { ok: false, error: `Unknown action: ${action}` };
    }
  }

  function getPageInfo() {
    return {
      url: window.location.href,
      title: document.title,
      provider,
      textLength: document.body.innerText.length,
    };
  }

  // Simple text-to-markdown conversion
  function textToMarkdown(body) {
    let markdown = '';
    body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,pre,code,a,strong,em').forEach((el) => {
      switch (el.tagName) {
        case 'H1': markdown += `\n# ${el.textContent}\n`; break;
        case 'H2': markdown += `\n## ${el.textContent}\n`; break;
        case 'H3': markdown += `\n### ${el.textContent}\n`; break;
        case 'H4': markdown += `\n#### ${el.textContent}\n`; break;
        case 'H5': markdown += `\n##### ${el.textContent}\n`; break;
        case 'H6': markdown += `\n###### ${el.textContent}\n`; break;
        case 'P': markdown += `${el.textContent}\n\n`; break;
        case 'LI': markdown += `- ${el.textContent}\n`; break;
        case 'PRE': markdown += `\n\`\`\`\n${el.textContent}\n\`\`\`\n`; break;
        case 'CODE': markdown += `\`${el.textContent}\``; break;
        case 'A': markdown += `[${el.textContent}](${el.href})`; break;
        case 'STRONG': markdown += `**${el.textContent}**`; break;
        case 'EM': markdown += `*${el.textContent}*`; break;
      }
    });
    return markdown;
  }

  // Evaluate script in page context using a function
  function evaluateInPage(script) {
    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function(script);
      return fn();
    } catch (e) {
      return { error: e.message };
    }
  }

  // ── Message listener (from background service worker) ───────────────────

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.type) {
      case 'submit_prompt':
        submitPrompt(msg.text)
          .then((result) => sendResponse(result))
          .catch((error) => sendResponse({ ok: false, error: error.message }));
        return true; // async

      case 'check_response':
        sendResponse(getResponse());
        return false;

      case 'execute_action':
        executeAction(msg.action, msg.args || {})
          .then((result) => sendResponse(result))
          .catch((error) => sendResponse({ ok: false, error: error.message }));
        return true; // async

      case 'get_page_info':
        sendResponse({ ok: true, ...getPageInfo() });
        return false;

      default:
        sendResponse({ ok: false, error: `Unknown message type: ${msg.type}` });
        return false;
    }
  });

  // ── Auto-detect response on page load ───────────────────────────────────

  // If the page already has a response loaded, mark it as complete
  window.addEventListener('load', () => {
    setTimeout(() => {
      checkResponseComplete();
    }, 2000);
  });
})();
