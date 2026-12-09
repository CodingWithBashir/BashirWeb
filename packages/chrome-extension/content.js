/**
 * BashirWeb Agent 1 Chrome Extension — Content Script
 *
 * Runs inside AI chat pages (ChatGPT, DeepSeek, Gemini, Claude). Handles:
 * - Page readiness detection
 * - CAPTCHA/challenge detection
 * - Submitting prompts through the chat input
 * - Detecting when a response is complete
 * - Extracting the response text
 * - Executing browser actions (navigate, click, fill, extract, scroll, wait)
 *
 * Communicates with the background service worker via chrome.runtime messages.
 */

(function () {
  'use strict';

  if (window.__bashirweb_content_injected) return;
  window.__bashirweb_content_injected = true;

  // ── Response detection state ────────────────────────────────────────────

  let responseComplete = false;
  let responseCountBefore = 0; // Count of assistant responses before this submission
  let previousResponseText = ''; // Text of last response before this submission
  let responseObserver = null;
  let responsePollInterval = null;
  let currentSubmitText = '';
  let responseSignature = '';
  let stablePollCount = 0;

  // ── Provider detection ──────────────────────────────────────────────────

  function detectProvider() {
    const hostname = window.location.hostname;
    if (hostname.includes('chatgpt.com') || hostname.includes('chat.openai.com')) return 'chatgpt';
    if (hostname.includes('chat.deepseek.com')) return 'deepseek';
    if (hostname.includes('gemini.google.com')) return 'gemini';
    if (hostname.includes('claude.ai')) return 'claude';
    return null;
  }

  const provider = detectProvider();

  // ── Provider-specific selectors (with fallbacks) ───────────────────────

  const PROVIDER_SELECTORS = {
    chatgpt: {
      input: [
        'textarea#prompt-textarea',
        'textarea[data-id]',
        'textarea[placeholder]',
        'div[contenteditable="true"][role="textbox"]',
        'textarea',
      ],
      sendButton: [
        'button[data-testid="send-button"]',
        'button[type="submit"]',
        'button:has(svg[data-testid="plus-icon"])',
        'button:has(svg)',
        'button[aria-label*="send" i]',
      ],
      responseContainers: [
        'div[data-message-author-role="assistant"] [class*="markdown"]',
        'div[data-message-author-role="assistant"] .prose',
        'div[data-message-author-role="assistant"]',
        'div.markdown',
        'main .prose',
      ],
      stopButton: [
        'button[aria-label*="stop" i]',
        'button[data-testid*="stop"]',
      ],
      typingIndicator: [
        '[class*="typing"]',
        '[class*="cursor"]',
        '[data-testid*="loading"]',
        'div.animate-pulse',
      ],
    },
    deepseek: {
      input: [
        'textarea[placeholder]',
        'textarea',
        'div[contenteditable="true"]',
        'div[role="textbox"]',
        'div[contenteditable="true"][role="textbox"]',
      ],
      sendButton: [
        'button[type="submit"]',
        'button[data-testid="send-button"]',
        'button:has(svg)',
        'button[aria-label*="send" i]',
        'button[class*="send" i]',
        'div[role="button"][class*="send" i]',
      ],
      responseContainers: [
        'div.ds-markdown',
        'div.message-content',
        'div[data-message-author-role="assistant"]',
      ],
      stopButton: [
        'button[aria-label*="stop" i]',
        'button[class*="stop"]',
        'button[class*="pause"]',
        'div[role="button"][class*="stop" i]',
        'div[role="button"][class*="pause" i]',
      ],
      typingIndicator: [
        '[class*="typing"]',
        '[class*="loading"]',
        '[class*="generating"]',
        'div.animate-pulse',
        'div[class*="pulse"]',
        'svg[class*="loading"]',
      ],
    },
    gemini: {
      input: [
        'textarea[aria-label]',
        'textarea[placeholder]',
        'textarea',
        'div[contenteditable="true"]',
      ],
      sendButton: [
        'button[aria-label*="Send" i]',
        'button[type="submit"]',
        'button.send-button',
        'button:has(svg)',
      ],
      responseContainers: [
        'div.conversation-container',
        'div.message-content',
        'div[class*="response"]',
        'div[class*="model-response"]',
      ],
      stopButton: [
        'button[aria-label*="stop" i]',
        'button[class*="stop"]',
      ],
      typingIndicator: [
        '[class*="typing"]',
        '[class*="loading"]',
        'div.animate-pulse',
      ],
    },
    claude: {
      input: [
        'textarea[aria-label*="Message" i]',
        'textarea[placeholder]',
        'textarea',
        'div[contenteditable="true"]',
      ],
      sendButton: [
        'button[aria-label*="Send" i]',
        'button[type="submit"]',
        'button.ant-btn-primary',
        'button:has(svg)',
      ],
      responseContainers: [
        'div.ant-message',
        'div[data-testid="message-content"]',
        'div[class*="assistant"]',
      ],
      stopButton: [
        'button[aria-label*="stop" i]',
        'button[class*="stop"]',
      ],
      typingIndicator: [
        '[class*="typing"]',
        '[class*="loading"]',
        'div.animate-pulse',
      ],
    },
  };

  const selectors = provider ? PROVIDER_SELECTORS[provider] : null;

  // ── CAPTCHA detection patterns ──────────────────────────────────────────

  const CAPTCHA_URL_PATTERNS = [
    /recaptcha/i,
    /hcaptcha/i,
    /turnstile/i,
    /cloudflare.*challenge/i,
    /cf-challenge/i,
    /perimeterx/i,
    /px-captcha/i,
  ];

  const CAPTCHA_ELEMENT_SELECTORS = [
    'iframe[src*="recaptcha"]',
    'iframe[src*="hcaptcha"]',
    'iframe[src*="turnstile"]',
    'iframe[src*="challenge-platform"]',
    'iframe[src*="cf-challenge"]',
    'div[class*="recaptcha"]',
    'div[class*="hcaptcha"]',
    'div[class*="turnstile"]',
    'div[class*="cf-challenge"]',
    'div[class*="cf-browser-verification"]',
    'div[class*="px-captcha"]',
    'input[name="g-recaptcha-response"]',
    'input[name="h-captcha-response"]',
  ];

  const CAPTCHA_VISIBLE_TEXTS = [
    'just a moment',
    'checking your browser',
    'ddos protection by',
    'attention required',
    'verify you are human',
    'verifying you are human',
    'please wait while we verify',
    'please verify you are human',
  ];

  function detectCaptcha() {
    if (!document.body) return false;

    // 1. Check for actual CAPTCHA iframes and elements (most reliable)
    for (const sel of CAPTCHA_ELEMENT_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) {
        // Only count if the element is visible (has size)
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return true;
      }
    }

    // 2. Check for CAPTCHA iframe URLs
    const iframes = document.querySelectorAll('iframe');
    for (const iframe of iframes) {
      const src = iframe.src || '';
      if (CAPTCHA_URL_PATTERNS.some((p) => p.test(src))) {
        const rect = iframe.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return true;
      }
    }

    // 3. Check for visible CAPTCHA page texts — only in headings/headline areas,
    //    not in body content (AI chat pages often mention these words naturally)
    const headlineSelectors = ['h1', 'h2', 'h3', 'title', '.cf-challenge-title', '.challenge-title'];
    for (const sel of headlineSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        const text = (el.innerText || el.textContent || '').toLowerCase().trim();
        if (CAPTCHA_VISIBLE_TEXTS.some((t) => text.includes(t))) return true;
      }
    }

    return false;
  }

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
    return (el.innerText || el.textContent || '').trim();
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ── Page readiness detection ─────────────────────────────────────────────

  function checkReady() {
    if (!document.body) return { ready: false, reason: 'No body element' };
    if (document.readyState !== 'complete' && document.readyState !== 'interactive') {
      return { ready: false, reason: `Document state: ${document.readyState}` };
    }

    // Check for login redirects or error pages
    const bodyText = (document.body.innerText || '').toLowerCase();
    if (bodyText.includes('sign in to continue') || bodyText.includes('please log in') ||
        bodyText.includes('authentication required') || bodyText.includes('login required')) {
      return { ready: false, reason: 'Login required' };
    }

    // Check for CAPTCHA
    if (detectCaptcha()) {
      return { ready: false, reason: 'CAPTCHA/challenge detected', captcha: true };
    }

    // Check for input field availability
    if (selectors) {
      const inputEl = findFirst(selectors.input);
      if (!inputEl) {
        return { ready: false, reason: 'Chat input not found' };
      }
    }

    return { ready: true };
  }

  // ── Prompt submission ──────────────────────────────────────────────────

  async function submitPrompt(text) {
    if (!selectors) throw new Error('Not an AI chat page');
    console.log('[Content Debug] submitPrompt called, text length:', text.length, 'provider:', provider);

    // Verify page is ready. If CAPTCHA is detected, the background.js
    // has already attempted to solve it — don't throw here, just wait
    // a moment and re-check. If it's still there after background's
    // auto-solve, the error will be caught upstream.
    const readyCheck = checkReady();
    if (!readyCheck.ready) {
      if (readyCheck.captcha) {
        // CAPTCHA detected — wait briefly for auto-resolution, then re-check
        console.log('[Content Debug] submitPrompt: CAPTCHA detected, waiting for auto-resolve');
        await new Promise((r) => setTimeout(r, 2000));
        const recheck = checkReady();
        if (recheck.captcha) {
          throw new Error('CAPTCHA still present after auto-solve attempt');
        }
      } else {
        throw new Error(`Page not ready: ${readyCheck.reason}`);
      }
    }

    const inputEl = findFirst(selectors.input);
    if (!inputEl) throw new Error('Could not find chat input field');

    currentSubmitText = text;
    responseComplete = false;
    responseSignature = '';
    stablePollCount = 0;
    responseCountBefore = findAll(selectors ? selectors.responseContainers : []).length;
    const prevEls = findAll(selectors ? selectors.responseContainers : []);
    previousResponseText = prevEls.length > 0 ? getTextContent(prevEls[prevEls.length - 1]) : '';

    // Clear the response observer
    if (responseObserver) {
      responseObserver.disconnect();
      responseObserver = null;
    }
    if (responsePollInterval) {
      clearInterval(responsePollInterval);
      responsePollInterval = null;
    }

    // Focus and type the prompt
    inputEl.focus();

    // Use native setter to trigger React/Vue reactivity
    if (inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT') {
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
    if (sendBtn && !sendBtn.disabled) {
      sendBtn.click();
    } else {
      // Fallback: press Enter
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    }

    // Verify submission happened — check if input is now empty or the message appears
    await sleep(500);
    const inputStillHasText = inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT'
      ? (inputEl.value || '').trim().length > 0
      : (inputEl.textContent || '').trim().length > 0;

    if (inputStillHasText) {
      // Try pressing Enter again
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      await sleep(300);
    }

    // Start observing for response
    startResponseObserver();

    return { ok: true, submitted: true };
  }

  // ── Response detection ──────────────────────────────────────────────────

  function startResponseObserver() {
    // Observe the LAST (most recent) response container for changes.
    // findAll returns elements in document order, so the last one is newest.
    const containers = findAll(selectors ? selectors.responseContainers : []);
    if (containers.length === 0) return;
    const targetContainer = containers[containers.length - 1];
    if (responseObserver) {
      responseObserver.disconnect();
    }
    responseObserver = new MutationObserver(() => {
      checkResponseProgress();
    });
    responseObserver.observe(targetContainer, { childList: true, subtree: true, characterData: true });

    // Poll periodically as a fallback
    if (responsePollInterval) clearInterval(responsePollInterval);
    responsePollInterval = setInterval(() => {
      checkResponseProgress();
    }, 1000);
  }

  function checkResponseProgress() {
    if (!selectors) return;

    // Get all response containers
    const responseEls = findAll(selectors.responseContainers);
    if (responseEls.length === 0) return;

    // Find the LAST response with meaningful content (same filtering as getResponse)
    const MIN_RESPONSE_LENGTH = 20;
    let lastResponse = null;
    let lastText = '';
    for (let i = responseEls.length - 1; i >= 0; i--) {
      const el = responseEls[i];
      const text = getTextContent(el);
      const trimmed = text.trim();
      if (!trimmed || trimmed.length < MIN_RESPONSE_LENGTH) continue;
      if (/^(gemini|chatgpt|deepseek|claude|assistant|model)\s+said\s*:?/i.test(trimmed)) continue;
      if (trimmed === currentSubmitText.trim()) continue;
      if (/^\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago/i.test(trimmed)) continue;
      if (trimmed.length < 30 && /\b(ago|just now|now|today|yesterday)\b/.test(trimmed) && !/[a-zA-Z]{20,}/.test(trimmed)) continue;
      lastResponse = el;
      lastText = text;
      break;
    }

    if (!lastResponse || !lastText || lastText.trim().length === 0) return;

    // Don't treat a stale previous response as a new one
    if (responseEls.length <= responseCountBefore && lastText.trim() === previousResponseText.trim()) return;

    // Calculate a signature to detect when text stabilizes
    const signature = lastText.length + ':' + lastText.slice(0, 100);
    if (signature === responseSignature) {
      // Text has stabilized — check if generation is complete
      if (!responseComplete) {
        const stopBtn = findFirst(selectors.stopButton);
        const typing = findFirst(selectors.typingIndicator);
        if (!stopBtn || stopBtn.disabled) {
          if (!typing) {
            responseComplete = true;
          }
        }
      }
    } else {
      responseSignature = signature;
      responseComplete = false; // Still generating
      stablePollCount = 0;
      // Send live thinking update to terminal
      sendThinkingUpdate(lastText);
    }

    // Time-based fallback
    if (signature === responseSignature && lastText.trim().length > 0) {
      stablePollCount++;
      if (stablePollCount >= 4 && !responseComplete) {
        const stopBtn = findFirst(selectors.stopButton);
        const typing = findFirst(selectors.typingIndicator);
        const stopActive = stopBtn && !stopBtn.disabled;
        if (!stopActive && !typing) {
          responseComplete = true;
        }
      }
    }
  }

  // Send live AI thinking text to the terminal via background event
  function sendThinkingUpdate(text) {
    try {
      chrome.runtime.sendMessage({ type: 'thinking_update', text: text.slice(0, 500) }).catch(() => {});
    } catch {
      // Ignore — SW might be asleep
    }
  }

  function getResponse() {
    if (!selectors) return { complete: false, text: '' };

    // Check for CAPTCHA first
    if (detectCaptcha()) {
      console.log('[Content Debug] getResponse: CAPTCHA detected');
      return { complete: false, text: '', captchaDetected: true };
    }

    const responseEls = findAll(selectors.responseContainers);
    console.log('[Content Debug] getResponse: found', responseEls.length, 'response containers');
    if (responseEls.length === 0) return { complete: false, text: '' };

    // Find the LAST response that has meaningful content.
    // Skip containers that only contain UI labels like "Gemini said",
    // "ChatGPT said", etc. — these are headers, not actual responses.
    const MIN_RESPONSE_LENGTH = 20;
    let lastResponse = null;
    let lastText = '';

    for (let i = responseEls.length - 1; i >= 0; i--) {
      const el = responseEls[i];
      const text = getTextContent(el);
      const trimmed = text.trim();

      // Skip empty, too-short, or UI-label-only responses
      if (!trimmed || trimmed.length < MIN_RESPONSE_LENGTH) continue;
      // Skip if it's just a label like "Gemini said" or "ChatGPT said"
      if (/^(gemini|chatgpt|deepseek|claude|assistant|model)\s+said\s*:?/i.test(trimmed)) continue;
      // Skip if it matches the submitted text
      if (trimmed === currentSubmitText.trim()) continue;
      // Skip timestamp-only or relative-time text like "1 minute ago", "2 hours ago"
      if (/^\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago/i.test(trimmed)) continue;
      // Skip if the text is mostly just a timestamp with no real content
      if (/^\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago\s*\d*\s*$/i.test(trimmed)) continue;
      // Skip if the text looks like just UI chrome (timestamps, navigation, etc.)
      if (trimmed.length < 30 && /\b(ago|just now|now|today|yesterday)\b/.test(trimmed) && !/[a-zA-Z]{20,}/.test(trimmed)) continue;

      lastResponse = el;
      lastText = text;
      break;
    }

    if (!lastResponse) {
      console.log('[Content Debug] getResponse: no meaningful response found, all too short or UI labels');
      return { complete: false, text: '' };
    }

    console.log('[Content Debug] getResponse: text length:', lastText.length, 'complete:', responseComplete, 'stablePollCount:', stablePollCount);

    // Don't return stale text if no new response has appeared
    if (responseEls.length <= responseCountBefore && lastText.trim() === previousResponseText.trim()) {
      return { complete: false, text: '' };
    }

    return {
      complete: responseComplete,
      text: lastText,
    };
  }

  function getLastThinkingText() {
    if (!selectors) return '';
    const responseEls = findAll(selectors.responseContainers);
    if (responseEls.length === 0) return '';
    for (let i = responseEls.length - 1; i >= 0; i--) {
      const text = getTextContent(responseEls[i]).trim();
      if (text.length >= 20 && !/^(gemini|chatgpt|deepseek|claude|assistant|model)\s+said\s*:?/i.test(text)) {
        return text;
      }
    }
    return '';
  }

  // ── Browser actions ─────────────────────────────────────────────────────

  async function executeAction(action, args) {
    switch (action) {
      case 'navigate':
        // Navigation is handled by background.js which opens a new tab.
        // Do NOT navigate this tab — it would lose the AI conversation.
        return { ok: false, error: 'Navigation must be handled by background.js (opens a new tab). Content script will not navigate.' };

      case 'get_url':
        return { ok: true, url: window.location.href };

      case 'get_title':
        return { ok: true, title: document.title };

      case 'get_page_info':
        return { ok: true, ...getPageInfo() };

      case 'extract_text':
        return { ok: true, text: document.body ? document.body.innerText : '' };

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

      case 'scroll': {
        const direction = args.direction || 'down';
        const amount = args.amount || 500;
        if (direction === 'down') {
          window.scrollBy(0, amount);
        } else {
          window.scrollBy(0, -amount);
        }
        return { ok: true };
      }

      case 'move_cursor': {
        // Move the mouse cursor to specific coordinates (uses CDP in background)
        const x = args.x || 0;
        const y = args.y || 0;
        // In content script context, we dispatch a synthetic mousemove event
        const el = document.elementFromPoint(x, y);
        if (el) {
          el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
          return { ok: true, movedTo: { x, y }, target: el.tagName };
        }
        return { ok: true, movedTo: { x, y }, target: null };
      }

      case 'click_cursor': {
        // Click at specific coordinates using synthetic mouse events
        const x = args.x || 0;
        const y = args.y || 0;
        const el = document.elementFromPoint(x, y);
        if (!el) return { ok: false, error: 'No element at coordinates (' + x + ',' + y + ')' };
        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y }));
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
        el.click();
        return { ok: true, clickedAt: { x, y }, target: el.tagName, text: (el.textContent || '').slice(0, 50) };
      }

      case 'drag_cursor': {
        // Drag from one point to another
        const fromX = args.fromX || 0;
        const fromY = args.fromY || 0;
        const toX = args.toX || 0;
        const toY = args.toY || 0;
        const steps = args.steps || 5;
        const startEl = document.elementFromPoint(fromX, fromY);
        if (!startEl) return { ok: false, error: 'No element at start coordinates' };
        startEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: fromX, clientY: fromY }));
        for (let i = 1; i <= steps; i++) {
          const cx = fromX + ((toX - fromX) * i) / steps;
          const cy = fromY + ((toY - fromY) * i) / steps;
          const el = document.elementFromPoint(cx, cy);
          if (el) el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: cx, clientY: cy }));
        }
        const endEl = document.elementFromPoint(toX, toY);
        if (endEl) {
          endEl.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: toX, clientY: toY }));
        }
        return { ok: true, dragged: true, from: { x: fromX, y: fromY }, to: { x: toX, y: toY } };
      }

      case 'scroll_cursor': {
        const x = args.x || 0;
        const y = args.y || 0;
        const direction = args.direction || 'down';
        const amount = args.amount || 300;
        const el = document.elementFromPoint(x, y) || document.body;
        const delta = direction === 'down' ? -amount : amount;
        el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: delta, clientX: x, clientY: y }));
        if (direction === 'down') window.scrollBy(0, amount);
        else window.scrollBy(0, -amount);
        return { ok: true, scrolledAt: { x, y }, direction, amount };
      }

      case 'search': {
        // Navigate to a search engine and search for a query
        const query = args.query || '';
        const engine = args.engine || 'google';
        const searchUrls = {
          google: 'https://www.google.com/search?q=',
          bing: 'https://www.bing.com/search?q=',
          duckduckgo: 'https://duckduckgo.com/?q=',
        };
        const baseUrl = searchUrls[engine] || searchUrls.google;
        const url = baseUrl + encodeURIComponent(query);
        window.location.href = url;
        return { ok: true, url, query, engine };
      }

      case 'hover': {
        // Hover over an element at coordinates
        const x = args.x || 0;
        const y = args.y || 0;
        const el = document.elementFromPoint(x, y);
        if (!el) return { ok: false, error: 'No element at coordinates (' + x + ',' + y + ')' };
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: x, clientY: y }));
        el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, clientX: x, clientY: y }));
        el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
        return { ok: true, hoveredAt: { x, y }, target: el.tagName };
      }

      case 'press_key': {
        const key = args.key || 'Enter';
        const el = document.activeElement || document.body;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) {
          el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
          el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
        }
        return { ok: true, pressed: key };
      }

      case 'get_links': {
        // Get all links on the page with their text and URLs
        const limit = args.limit || 30;
        const links = [];
        const anchors = document.querySelectorAll('a[href]');
        for (const a of anchors) {
          const href = a.href;
          if (!href || href.startsWith('javascript:')) continue;
          const text = (a.textContent || '').trim().slice(0, 100);
          links.push({ text: text || href, href });
          if (links.length >= limit) break;
        }
        return { ok: true, count: links.length, links };
      }

      case 'back': {
        window.history.back();
        return { ok: true, navigated: 'back' };
      }

      case 'forward': {
        window.history.forward();
        return { ok: true, navigated: 'forward' };
      }

      case 'screenshot': {
        // Take a screenshot using the MediaDevices API (limited but works)
        return { ok: false, error: 'Screenshots require CDP. Use get_page_info or extract instead.' };
      }

      case 'record_video': {
        // Recording video requires CDP or MediaRecorder — not available in content script
        return { ok: false, error: 'Video recording requires background CDP support. Use the navigate + extract workflow instead.' };
      }

      case 'wait':
        await sleep(args.ms || 1000);
        return { ok: true };

      case 'solve_captcha': {
        // Attempt to auto-solve common CAPTCHA types
        const result = trySolveCaptcha();
        return { ok: true, ...result };
      }

      case 'evaluate': {
        const result = evaluateInPage(args.script);
        return { ok: true, result };
      }

      case 'check_captcha': {
        // Check both widget presence AND response field population.
        // A solved CAPTCHA may still show the widget visually, but the
        // response field will be filled with a token.
        const widgetDetected = detectCaptcha();
        // Check for g-recaptcha-response / h-captcha-response fields
        const recaptchaResponse = document.querySelector('[name="g-recaptcha-response"]');
        const hcaptchaResponse = document.querySelector('[name="h-captcha-response"]');
        const recaptchaToken = recaptchaResponse?.value || '';
        const hcaptchaToken = hcaptchaResponse?.value || '';
        const hasToken = recaptchaToken.length > 0 || hcaptchaToken.length > 0;
        // If widget is present but token exists, it's solved
        const captchaDetected = widgetDetected && !hasToken;
        return {
          ok: true,
          captchaDetected,
          widgetDetected,
          hasToken,
          recaptchaTokenLen: recaptchaToken.length,
          hcaptchaTokenLen: hcaptchaToken.length,
        };
      }

      default:
        return { ok: false, error: `Unknown action: ${action}` };
    }
  }

  // ── CAPTCHA auto-solve ─────────────────────────────────────────────────

  function trySolveCaptcha() {
    const attempts = [];

    // 1. Try reCAPTCHA checkbox (iframe based)
    const recaptchaIframes = document.querySelectorAll(
      'iframe[src*="recaptcha"], iframe[title*="recaptcha" i], iframe[title*="ReCAPTCHA"]'
    );
    for (const iframe of recaptchaIframes) {
      const rect = iframe.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        // Try clicking the iframe area (reCAPTCHA checkbox)
        iframe.click();
        attempts.push('clicked reCAPTCHA checkbox');
        break;
      }
    }

    // 2. Try hCaptcha checkbox
    const hcaptchaIframes = document.querySelectorAll(
      'iframe[src*="hcaptcha"], iframe[title*="hcaptcha" i], iframe[title*="hCaptcha"]'
    );
    for (const iframe of hcaptchaIframes) {
      const rect = iframe.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        iframe.click();
        attempts.push('clicked hCaptcha checkbox');
        break;
      }
    }

    // 3. Try Cloudflare Turnstile
    const turnstileIframes = document.querySelectorAll(
      'iframe[src*="turnstile"], iframe[title*="turnstile" i]'
    );
    for (const iframe of turnstileIframes) {
      const rect = iframe.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        iframe.click();
        attempts.push('clicked Turnstile checkbox');
        break;
      }
    }

    // 4. Try clicking any CAPTCHA-like checkbox button
    const captchaButtons = document.querySelectorAll(
      '[class*="recaptcha"], [class*="hcaptcha"], [class*="turnstile"], ' +
      '[id*="recaptcha"], [id*="hcaptcha"], [id*="turnstile"]'
    );
    for (const btn of captchaButtons) {
      const rect = btn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        btn.click();
        attempts.push('clicked CAPTCHA element');
        break;
      }
    }

    // 5. Cloudflare "Just a moment" — just wait, it auto-resolves
    const bodyText = (document.body.innerText || '').toLowerCase();
    if (bodyText.includes('just a moment') || bodyText.includes('checking your browser')) {
      attempts.push('Cloudflare challenge — waiting for auto-resolution');
      // Wait up to 15 seconds for Cloudflare to auto-resolve
      return {
        captchaType: 'cloudflare',
        action: 'wait',
        message: 'Cloudflare challenge detected. Waiting for auto-resolution (usually 5-15 seconds).',
        attempts,
      };
    }

    if (attempts.length === 0) {
      return {
        captchaType: 'unknown',
        action: 'failed',
        message: 'No CAPTCHA widget found to click. Manual resolution required.',
        attempts,
      };
    }

    return {
      captchaType: 'clicked',
      action: 'attempted',
      message: `Attempted to solve CAPTCHA by clicking. ${attempts.join(', ')}`,
      attempts,
    };
  }

  function getPageInfo() {
    return {
      url: window.location.href,
      title: document.title,
      provider,
      textLength: document.body ? document.body.innerText.length : 0,
      readyState: document.readyState,
      captchaDetected: detectCaptcha(),
    };
  }

  // Simple text-to-markdown conversion
  function textToMarkdown(body) {
    if (!body) return '';
    let markdown = '';
    body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,pre,code,a,strong,em,table').forEach((el) => {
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
        case 'TABLE': markdown += `\n${el.textContent}\n`; break;
      }
    });
    return markdown;
  }

  function evaluateInPage(script) {
    try {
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
        console.log('[Content Debug] submit_prompt received, text:', msg.text?.slice(0, 50), 'provider:', provider);
        submitPrompt(msg.text)
          .then((result) => {
            console.log('[Content Debug] submit_prompt result:', result);
            sendResponse(result);
          })
          .catch((error) => {
            console.error('[Content Debug] submit_prompt error:', error.message);
            sendResponse({ ok: false, error: error.message });
          });
        return true;

      case 'check_response':
        sendResponse(getResponse());
        return false;

      case 'get_thinking':
        sendResponse({ text: responseSignature ? getLastThinkingText() : '' });
        return false;

      case 'check_captcha':
        sendResponse({ captchaDetected: detectCaptcha() });
        return false;

      case 'check_ready':
        sendResponse(checkReady());
        return false;

      case 'execute_action':
        executeAction(msg.action, msg.args || {})
          .then((result) => sendResponse(result))
          .catch((error) => sendResponse({ ok: false, error: error.message }));
        return true;

      case 'get_page_info':
        sendResponse({ ok: true, ...getPageInfo() });
        return false;

      default:
        sendResponse({ ok: false, error: `Unknown message type: ${msg.type}` });
        return false;
    }
  });

  // ── Auto-detect response on page load ───────────────────────────────────

  window.addEventListener('load', () => {
    setTimeout(() => {
      checkResponseProgress();
    }, 2000);
  });
})();
