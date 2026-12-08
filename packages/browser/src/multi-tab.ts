/**
 * Multi-Tab Orchestration — manage and coordinate multiple browser tabs
 * or windows simultaneously for complex multi-step workflows.
 */

import { ValidationError } from '@dream_engine/core';

export interface TabInfo {
  id: string;
  url: string;
  title: string;
  /** Whether the tab is active. */
  active: boolean;
  /** Creation time. */
  createdAt: string;
}

export interface TabOperationResult {
  success: boolean;
  tab: TabInfo;
  error?: string;
}

/**
 * Manages multiple browser tabs with coordination.
 */
export class TabOrchestrator {
  private tabs = new Map<string, TabInfo>();
  private activeTabId: string | null = null;

  /** Registers a new tab. */
  register(id: string, url: string, title: string): TabInfo {
    if (this.tabs.has(id)) {
      throw new ValidationError(`Tab already exists: ${id}`);
    }
    const tab: TabInfo = {
      id,
      url,
      title,
      active: true,
      createdAt: new Date().toISOString(),
    };
    this.tabs.set(id, tab);
    this.activeTabId = id;
    return tab;
  }

  /** Gets a tab by ID. */
  get(id: string): TabInfo | undefined {
    return this.tabs.get(id);
  }

  /** Lists all tabs. */
  list(): TabInfo[] {
    return [...this.tabs.values()];
  }

  /** Switches to a different tab. */
  switchTo(id: string): TabOperationResult {
    const tab = this.tabs.get(id);
    if (!tab) {
      return { success: false, tab: { id, url: '', title: '', active: false, createdAt: '' }, error: `Tab not found: ${id}` };
    }
    // Deactivate previous active tab
    if (this.activeTabId) {
      const prev = this.tabs.get(this.activeTabId);
      if (prev) prev.active = false;
    }
    tab.active = true;
    this.activeTabId = id;
    return { success: true, tab };
  }

  /** Closes a tab. */
  close(id: string): TabOperationResult {
    const tab = this.tabs.get(id);
    if (!tab) {
      return { success: false, tab: { id, url: '', title: '', active: false, createdAt: '' }, error: `Tab not found: ${id}` };
    }
    this.tabs.delete(id);
    if (this.activeTabId === id) {
      this.activeTabId = [...this.tabs.values()][0]?.id ?? null;
      if (this.activeTabId) {
        const newActive = this.tabs.get(this.activeTabId);
        if (newActive) newActive.active = true;
      }
    }
    return { success: true, tab };
  }

  /** Gets the currently active tab. */
  active(): TabInfo | null {
    return this.activeTabId ? this.tabs.get(this.activeTabId) ?? null : null;
  }

  /** Gets the count of open tabs. */
  count(): number {
    return this.tabs.size;
  }

  /** Generates a unique tab ID. */
  static generateId(): string {
    return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }
}

/**
 * Runs a function across multiple tabs in parallel.
 */
export async function parallelAcrossTabs<T>(
  tabIds: string[],
  fn: (tabId: string) => Promise<T>,
  concurrency: number = 4,
): Promise<Map<string, { success: boolean; result?: T; error?: string }>> {
  const results = new Map<string, { success: boolean; result?: T; error?: string }>();

  // Simple concurrency limiter
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, tabIds.length) }, async () => {
    while (index < tabIds.length) {
      const tabId = tabIds[index++]!;
      try {
        const result = await fn(tabId);
        results.set(tabId, { success: true, result });
      } catch (error) {
        results.set(tabId, { success: false, error: (error as Error).message });
      }
    }
  });

  await Promise.all(workers);
  return results;
}

export { ValidationError };
