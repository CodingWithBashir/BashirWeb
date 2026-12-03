/**
 * Test discovery: finds test files under the test directories and applies
 * match/ignore patterns, project filters and grep/tag filters.
 */
import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TestProjectConfig } from './types.js';

const BS = String.fromCharCode(92); // backslash character

/** A discovered test file. */
export interface DiscoveredFile {
  /** Absolute path of the test file. */
  path: string;
  /** Directory the file belongs to (for project matching). */
  dir: string;
  /** Relative path from the root being scanned. */
  relativePath: string;
}

/** Converts a glob-ish pattern (`**` + `*.test.ts`, `*.spec.ts`) into a matcher. */
function patternToRegExp(pattern: string): RegExp {
  // Normalise separators, then translate glob tokens to regex.
  const normalized = pattern.split(BS).join('/').replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        // `**` matches across separators (including none).
        re += '.*';
        i++;
        if (normalized[i + 1] === '/') i++;
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '.') {
      re += BS + '.';
    } else if ((BS + '^$+{}()|[]').includes(ch)) {
      re += BS + ch;
    } else {
      re += ch;
    }
  }
  return new RegExp(`^${re}$`);
}

const cache = new Map<string, RegExp>();
function matcher(pattern: string): RegExp {
  const cached = cache.get(pattern);
  if (cached) return cached;
  const re = patternToRegExp(pattern);
  cache.set(pattern, re);
  return re;
}

/** Expands a root directory into test files using the given match/ignore patterns. */
export function discoverFiles(
  root: string,
  options: { testMatch: string[]; testIgnore: string[] } = { testMatch: ['**/*.test.ts', '**/*.spec.ts'], testIgnore: [] },
): DiscoveredFile[] {
  if (!existsSync(root)) return [];
  const matchers = options.testMatch.map(matcher);
  const ignores = options.testIgnore.map(matcher);
  const out: DiscoveredFile[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name)) continue;
      const rel = relative(root, full).split(BS).join('/');
      if (matchers.some((m) => m.test(rel))) {
        if (!ignores.some((m) => m.test(rel))) {
          out.push({ path: full, dir, relativePath: rel });
        }
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Assigns a file to a project based on `testDir` / `testMatch` / name. */
export function projectForFile(file: DiscoveredFile, projects: TestProjectConfig[], fallback: string): TestProjectConfig {
  const rel = file.relativePath.toLowerCase();
  for (const project of projects) {
    if (project.testDir && file.relativePath.startsWith(project.testDir)) return project;
    if (project.name.toLowerCase() === rel) return project;
    if (project.testMatch && project.testMatch.some((m) => matcher(m).test(rel))) return project;
  }
  return { name: fallback };
}

/** Resolves the set of projects to run, from `test.projects` and CLI selection. */
export function resolveProjects(
  projects: TestProjectConfig[],
  selection: string | string[] | undefined,
  fallback: string,
): TestProjectConfig[] {
  if (!projects.length) return [{ name: fallback }];
  if (!selection) return projects;
  const names = Array.isArray(selection) ? selection : [selection];
  const selected = projects.filter((p) => names.includes(p.name));
  if (selected.length) return selected;
  // Selection can also target the implicit default project.
  return names.map((name) => ({ name }));
}

/** Builds the URL used to import a test file in a worker. */
export function fileToUrl(path: string): string {
  return pathToFileURL(path).href;
}

/** Resolves the root directory for a project (absolute). */
export function projectRoot(baseDir: string, testDir: string): string {
  return isAbsolute(testDir) ? testDir : resolve(baseDir, testDir);
}
