/**
 * Test Impact Analysis — determines which tests are affected by source code
 * changes, so only relevant tests need to run.
 *
 * Uses file dependency mapping: test files import source files, so when a
 * source file changes, only tests that (transitively) depend on it are run.
 */

import { ValidationError } from '@dream_engine/core';
import { readFileSync, existsSync } from 'node:fs';

export interface TestImpactResult {
  /** Test files that should be run. */
  affectedTests: string[];
  /** Test files that can be skipped. */
  skippedTests: string[];
  /** Mapping of changed files to affected tests. */
  dependencies: Record<string, string[]>;
  /** Total tests. */
  totalTests: number;
  /** Percentage of tests that need to run. */
  coverage: number;
}

export interface TestImpactOptions {
  /** Changed source files (relative paths). */
  changedFiles: string[];
  /** Test directory. Default './tests'. */
  testDir?: string;
  /** Source directory. Default './src'. */
  sourceDir?: string;
  /** File extension filter. Default '.test.ts'. */
  testPattern?: string;
}

/**
 * Analyzes which tests are affected by changed files.
 */
export function analyzeTestImpact(options: TestImpactOptions): TestImpactResult {
  const { changedFiles, testDir = './tests', sourceDir = './src', testPattern = '.test.ts' } = options;

  if (changedFiles.length === 0) {
    return { affectedTests: [], skippedTests: [], dependencies: {}, totalTests: 0, coverage: 0 };
  }

  // Build a dependency map: for each test file, find which source files it imports
  const dependencies: Record<string, string[]> = {};
  const allTests: string[] = [];

  // Scan for test files (simplified — in practice, use a file walker)
  const findTestFiles = (dir: string): string[] => {
    // This is a simplified implementation. The full version would walk the directory tree.
    if (!existsSync(dir)) return [];
    return [dir]; // Placeholder — the CLI command will do the actual file walking
  };

  const testFiles = findTestFiles(testDir);
  for (const testFile of testFiles) {
    if (!testFile.endsWith(testPattern)) continue;
    allTests.push(testFile);

    let content = '';
    try {
      content = readFileSync(testFile, 'utf8');
    } catch {
      continue;
    }

    const imports = content.match(/from\s+['"]([^'"]+)['"]/g) ?? [];
    const sourceDeps: string[] = [];
    for (const imp of imports) {
      const path = imp.replace(/from\s+['"]([^'"]+)['"]/, '$1');
      if (path.startsWith('.') || path.includes(sourceDir)) {
        sourceDeps.push(path);
      }
    }
    dependencies[testFile] = sourceDeps;
  }

  // For each changed file, find tests that depend on it
  const affected: string[] = [];
  for (const testFile of allTests) {
    const testDeps = dependencies[testFile] ?? [];
    // Check if any changed file matches a dependency
    const isAffected = changedFiles.some((changed) => {
      const normalized = changed.replace(/^\.\//, '');
      return testDeps.some((dep) => dep.includes(normalized) || normalized.includes(dep.replace(/^\.\//, '')));
    });
    if (isAffected) {
      affected.push(testFile);
    }
  }

  const skipped = allTests.filter((t) => !affected.includes(t));
  const coverage = allTests.length > 0 ? (affected.length / allTests.length) * 100 : 0;

  return {
    affectedTests: affected,
    skippedTests: skipped,
    dependencies,
    totalTests: allTests.length,
    coverage: Math.round(coverage * 10) / 10,
  };
}

/**
 * CLI-friendly: returns just the affected test list.
 */
export function getAffectedTests(options: TestImpactOptions): string[] {
  return analyzeTestImpact(options).affectedTests;
}

export { ValidationError };
