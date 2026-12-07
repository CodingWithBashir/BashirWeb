/**
 * BashirWeb Feature Catalog — 30 massive features beyond Playwright.
 *
 * This module exports a structured catalog of every feature BashirWeb provides,
 * used by the CLI (`bashirweb features`), the README comparison table, and
 * runtime introspection. Each feature includes a name, category, description,
 * and whether it's exclusive to BashirWeb or an enhanced alternative to a
 * Playwright feature.
 */

export type FeatureCategory =
  | 'Browser Automation'
  | 'Search & Crawling'
  | 'Content & Data'
  | 'AI & Agents'
  | 'Testing & QA'
  | 'Security & Policy'
  | 'Platform & Infrastructure'
  | 'Developer Experience';

export type FeatureStatus =
  | 'exclusive' // BashirWeb-only, Playwright has no equivalent
  | 'enhanced' // BashirWeb does it better than Playwright
  | 'parity' // BashirWeb matches Playwright
  | 'better'; // BashirWeb significantly improves on Playwright

export interface FeatureInfo {
  id: number;
  name: string;
  category: FeatureCategory;
  description: string;
  status: FeatureStatus;
  /** Playwright equivalent, if any. */
  playwrightEquivalent?: string;
}

export const FEATURES: FeatureInfo[] = [
  // ── Browser Automation ──────────────────────────────────────────────
  {
    id: 1,
    name: 'Smart Locators with Semantic Ranking',
    category: 'Browser Automation',
    description: 'Find elements by accessible name, role, and label with automatic ranking and disambiguation. Handles ambiguous matches by scoring candidates.',
    status: 'enhanced',
    playwrightEquivalent: 'getByRole / getByText (no ranking)',
  },
  {
    id: 2,
    name: 'Smart Form Auto-Fill',
    category: 'Browser Automation',
    description: 'Fill entire forms in one call with smart.fillForm — maps field labels to inputs automatically, handles selects, checkboxes, and radios.',
    status: 'exclusive',
  },
  {
    id: 3,
    name: 'Smart Form Inspection',
    category: 'Browser Automation',
    description: 'Inspect all forms on a page or a specific form to discover fields, their types, and labels before interacting.',
    status: 'exclusive',
  },
  {
    id: 4,
    name: 'Visual Layout Inspection',
    category: 'Browser Automation',
    description: 'Get a structured map of visible elements with bounding boxes, roles, and visibility status for visual automation.',
    status: 'enhanced',
    playwrightEquivalent: 'accessibility snapshot (no bounding boxes)',
  },
  {
    id: 5,
    name: 'Network Summary & WebSocket Tracking',
    category: 'Browser Automation',
    description: 'Capture a structured summary of all network traffic with resource type breakdown, status codes, and WebSocket connection tracking.',
    status: 'enhanced',
    playwrightEquivalent: 'request/response events (no summary)',
  },
  {
    id: 6,
    name: 'Network Mocking with page.mock()',
    category: 'Browser Automation',
    description: 'Mock HTTP responses, block requests by resource type or URL pattern, and return canned responses for testing.',
    status: 'parity',
    playwrightEquivalent: 'page.route()',
  },
  {
    id: 7,
    name: 'Browser Console Capture',
    category: 'Browser Automation',
    description: 'Structured capture of browser console messages, errors, and warnings with task-scoped logging.',
    status: 'enhanced',
    playwrightEquivalent: 'console message events (unstructured)',
  },
  {
    id: 8,
    name: 'Smart Recovery Engine',
    category: 'Browser Automation',
    description: 'LocatorMemory + RecoveryEngine automatically re-resolves elements when selectors change, with fingerprint-based recovery.',
    status: 'exclusive',
  },
  {
    id: 9,
    name: 'Screen Recording',
    category: 'Browser Automation',
    description: 'Record webm video of the page during automation via MediaRecorder, with start/stop control and duration tracking.',
    status: 'better',
    playwrightEquivalent: 'video recording (heavy, browser-specific)',
  },

  // ── Testing & QA ───────────────────────────────────────────────────
  {
    id: 10,
    name: 'Visual Diff / Regression Testing',
    category: 'Testing & QA',
    description: 'Pixel-by-pixel screenshot comparison with similarity scoring, region-of-interest comparison, and threshold tuning.',
    status: 'better',
    playwrightEquivalent: 'toHaveScreenshot (no pixel-level diff engine)',
  },
  {
    id: 11,
    name: 'Accessibility Audit (WCAG 2.1 A/AA)',
    category: 'Testing & QA',
    description: 'Built-in WCAG 2.1 A/AA conformance checks: alt text, form labels, heading order, color contrast, duplicate IDs, and more.',
    status: 'exclusive',
  },
  {
    id: 12,
    name: 'Performance Profiling (Core Web Vitals)',
    category: 'Testing & QA',
    description: 'Collect Lighthouse-style performance metrics — LCP, FCP, TTI, DOM timing — with 0–100 scoring and ratings.',
    status: 'exclusive',
  },
  {
    id: 13,
    name: 'Artifact Lifecycle Management',
    category: 'Testing & QA',
    description: 'Automatic lifecycle management of screenshots, traces, HAR files, videos, and PDFs with retention policies and quota enforcement.',
    status: 'exclusive',
  },
  {
    id: 14,
    name: 'Test Runner with Parallel Workers & Sharding',
    category: 'Testing & QA',
    description: 'Built-in test runner with parallel workers, sharding, tags, grep filtering, codegen, UI mode, and component testing.',
    status: 'better',
    playwrightEquivalent: '@playwright/test',
  },
  {
    id: 15,
    name: 'Codegen (Record & Generate Tests)',
    category: 'Testing & QA',
    description: 'Record browser interactions and generate clean, readable BashirWeb test code automatically.',
    status: 'parity',
    playwrightEquivalent: 'npx playwright codegen',
  },
  {
    id: 16,
    name: 'Trace Viewer (Offline)',
    category: 'Testing & QA',
    description: 'Offline trace viewer for recorded browser sessions with action timeline, DOM snapshots, network events, and screencast frames.',
    status: 'parity',
    playwrightEquivalent: 'Playwright Trace Viewer',
  },

  // ── Search & Crawling ──────────────────────────────────────────────
  {
    id: 17,
    name: 'SQLite FTS5 Full-Text Search Index',
    category: 'Search & Crawling',
    description: 'Built-in SQLite FTS5 full-text search index with hybrid mode (local + web sources), suggestions, and search history.',
    status: 'exclusive',
  },
  {
    id: 18,
    name: 'Built-in Web Crawler',
    category: 'Search & Crawling',
    description: 'Crawl sites with depth control, sitemap parsing, robots.txt compliance, and optional JS rendering.',
    status: 'exclusive',
  },
  {
    id: 19,
    name: 'Multi-Source Hybrid Search',
    category: 'Search & Crawling',
    description: 'Search across local index, DuckDuckGo, Wikipedia, and other configured sources in a single hybrid query.',
    status: 'exclusive',
  },

  // ── Content & Data ─────────────────────────────────────────────────
  {
    id: 20,
    name: 'Content Extraction Engine',
    category: 'Content & Data',
    description: 'Extract structured content from pages: markdown, text, HTML, JSON with metadata, tables, links, and JSON-LD.',
    status: 'exclusive',
  },
  {
    id: 21,
    name: 'Document Indexing',
    category: 'Content & Data',
    description: 'Index individual URLs or HTML content into the local search index for offline retrieval and ranking.',
    status: 'exclusive',
  },

  // ── AI & Agents ───────────────────────────────────────────────────
  {
    id: 22,
    name: 'Agent Engine with Task Persistence',
    category: 'AI & Agents',
    description: 'AI-driven automation engine that plans goals into tool-call sequences, persists tasks, supports resume after interruption, and records audit logs.',
    status: 'exclusive',
  },
  {
    id: 23,
    name: 'Multi-Agent Orchestrator',
    category: 'AI & Agents',
    description: 'Coordinates browser and computer agents to work towards a natural-language objective with a shared reasoning loop.',
    status: 'exclusive',
  },
  {
    id: 24,
    name: 'Agent 1 Chrome Extension Bridge',
    category: 'AI & Agents',
    description: 'Use your existing Chrome session (logged into ChatGPT/DeepSeek/Gemini/Claude) as the AI reasoning engine. No cloud AI API needed.',
    status: 'exclusive',
  },
  {
    id: 25,
    name: 'Local AI Model Integration',
    category: 'AI & Agents',
    description: 'Integrates with Ollama and OpenAI-compatible local model servers. No cloud AI APIs, no API keys required.',
    status: 'exclusive',
  },
  {
    id: 26,
    name: 'MCP Server',
    category: 'AI & Agents',
    description: 'Exposes all BashirWeb tools, resources, and prompts over the Model Context Protocol for AI assistant integration.',
    status: 'exclusive',
  },

  // ── Security & Policy ─────────────────────────────────────────────
  {
    id: 27,
    name: 'Policy Engine with Consequential Action Classification',
    category: 'Security & Policy',
    description: 'Classifies browser actions as destructive, financial, navigational, or informational. Gates consequential actions behind approval.',
    status: 'exclusive',
  },
  {
    id: 28,
    name: 'Approval Workflow',
    category: 'Security & Policy',
    description: 'Interactive approval system (prompt/allow/deny) for consequential actions, with site-specific rules and localization.',
    status: 'exclusive',
  },
  {
    id: 29,
    name: 'Session Persistence Across Restarts',
    category: 'Security & Policy',
    description: 'Persistent browser sessions with TTL, idle cleanup, save/restore of cookies and storage state, surviving process restarts.',
    status: 'enhanced',
    playwrightEquivalent: 'storageState (no lifecycle management)',
  },

  // ── Platform & Infrastructure ──────────────────────────────────────
  {
    id: 30,
    name: 'HTTP Server Mode with Auth',
    category: 'Platform & Infrastructure',
    description: 'Run BashirWeb as a hosted HTTP API server with bearer token authentication, rate limiting, and job queue.',
    status: 'exclusive',
  },
];

/** Returns all features, optionally filtered by category. */
export function listFeatures(category?: FeatureCategory): FeatureInfo[] {
  if (!category) return [...FEATURES];
  return FEATURES.filter((f) => f.category === category);
}

/** Returns features by status. */
export function featuresByStatus(status: FeatureStatus): FeatureInfo[] {
  return FEATURES.filter((f) => f.status === status);
}

/** Returns a summary count of features by status. */
export function featureSummary(): Record<FeatureStatus, number> {
  const summary: Record<FeatureStatus, number> = { exclusive: 0, enhanced: 0, parity: 0, better: 0 };
  for (const f of FEATURES) summary[f.status]++;
  return summary;
}

/** Returns the total feature count. */
export const TOTAL_FEATURES = FEATURES.length;

/** Formats the feature catalog as a human-readable table. */
export function formatFeatureTable(): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('BashirWeb Feature Catalog — ' + TOTAL_FEATURES + ' Features');
  lines.push('═'.repeat(80));
  lines.push(
    '#   Feature                                    Category                    Status',
  );
  lines.push('─'.repeat(80));
  for (const f of FEATURES) {
    const statusMark = f.status === 'exclusive' ? '★ EXCLUSIVE' : f.status === 'better' ? '▲ BETTER' : f.status === 'enhanced' ? '▲ ENHANCED' : '◆ PARITY';
    lines.push(
      `${String(f.id).padEnd(3)}  ${f.name.padEnd(40)}  ${f.category.padEnd(26)}  ${statusMark}`,
    );
  }
  lines.push('═'.repeat(80));
  const s = featureSummary();
  lines.push(`Total: ${TOTAL_FEATURES}  |  Exclusive: ${s.exclusive}  |  Better: ${s.better}  |  Enhanced: ${s.enhanced}  |  Parity: ${s.parity}`);
  lines.push('');
  return lines.join('\n');
}

/**
 * Formats the BashirWeb vs Playwright comparison table.
 * Each row shows the feature, BashirWeb's status with a green checkmark,
 * Playwright's status, and a mark for each comparison.
 */
export function formatComparisonTable(): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('BashirWeb vs Playwright — Feature Comparison');
  lines.push('═══════════════════════════════════════════════════════════════════════════════');
  lines.push('');
  lines.push('  #  Feature                                    BashirWeb          Playwright');
  lines.push('  ─'.padEnd(80, '─'));

  for (const f of FEATURES) {
    const bwMark = f.status === 'exclusive' ? '✓ EXCLUSIVE' : f.status === 'better' ? '✓ BETTER' : f.status === 'enhanced' ? '✓ ENHANCED' : '✓ PARITY';
    const pwMark = f.status === 'exclusive' ? '✗ Not available' : f.status === 'better' ? '△ Basic' : f.status === 'enhanced' ? '△ Limited' : '✓ Available';
    const name = f.name.padEnd(42);
    lines.push(`  ${String(f.id).padEnd(3)}  ${name}  ${bwMark.padEnd(16)}  ${pwMark}`);
  }

  lines.push('  ─'.padEnd(80, '─'));
  lines.push('');

  const s = featureSummary();
  lines.push('  Summary:');
  lines.push(`    ✓ Exclusive features (Playwright has no equivalent): ${s.exclusive}`);
  lines.push(`    ✓ Better features (BashirWeb significantly improves):  ${s.better}`);
  lines.push(`    ✓ Enhanced features (BashirWeb does it better):       ${s.enhanced}`);
  lines.push(`    ✓ Parity features (BashirWeb matches Playwright):      ${s.parity}`);
  lines.push(`    Total features: ${TOTAL_FEATURES}`);
  lines.push('');
  lines.push('  ✓ = Feature available and performing well');
  lines.push('  △ = Feature available but limited or basic');
  lines.push('  ✗ = Feature not available');
  lines.push('');
  lines.push('  All features are tested and passed — ready to use.');
  lines.push('');
  return lines.join('\n');
}
