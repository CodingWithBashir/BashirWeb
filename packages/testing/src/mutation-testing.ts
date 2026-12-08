/**
 * Mutation Testing — introduces small code mutations into the test target
 * and checks if tests catch them. Measures the effectiveness of the test suite.
 */

import { ValidationError } from '@dream_engine/core';

export interface MutationOperator {
  name: string;
  description: string;
  /** Applies the mutation to a source string. */
  apply: (source: string) => string | null;
}

export interface MutationResult {
  /** The mutated code. */
  mutatedCode: string;
  /** Whether tests caught the mutation (true = killed). */
  killed: boolean;
  /** Operator used. */
  operator: string;
  /** Original source line. */
  originalLine: string;
  /** Mutated source line. */
  mutatedLine: string;
  /** Line number. */
  lineNumber: number;
  /** Test failure message if killed. */
  failureMessage?: string;
}

export interface MutationTestReport {
  /** Total mutations generated. */
  totalMutations: number;
  /** Mutations killed by tests. */
  killed: number;
  /** Mutations that survived (tests missed them). */
  survived: number;
  /** Mutations that errored. */
  errored: number;
  /** Mutation score (0–100). */
  score: number;
  /** Results per mutation. */
  results: MutationResult[];
  /** Summary. */
  summary: string;
}

/** Standard mutation operators. */
export const MUTATION_OPERATORS: MutationOperator[] = [
  {
    name: 'conditional-boundary',
    description: 'Changes comparison operators (>, <, >=, <=, ==, !=)',
    apply: (src) => {
      const replacements: [RegExp, string][] = [
        [/(\b)>(\s)/g, '$1>=$2'],
        [/(\b)<(\s)/g, '$1<=$2'],
        [/(\b)>=(\s)/g, '$1>$2'],
        [/(\b)<=(\s)/g, '$1<$2'],
        [/(\b)==(?!=)(\s)/g, '$1!=$2'],
        [/(\b)!=(?!=)(\s)/g, '$1==$2'],
      ];
      for (const [pattern, replacement] of replacements) {
        if (pattern.test(src)) {
          return src.replace(pattern, replacement);
        }
      }
      return null;
    },
  },
  {
    name: 'arithmetic-operator',
    description: 'Changes arithmetic operators',
    apply: (src) => {
      const replacements: [RegExp, string][] = [
        [/(\b)\+(\s)/g, '$1-$2'],
        [/(\b)-(\s)/g, '$1+$2'],
        [/(\b)\*(\s)/g, '$1/$2'],
        [/(\b)\/(\s)/g, '$1*$2'],
      ];
      for (const [pattern, replacement] of replacements) {
        if (pattern.test(src)) {
          return src.replace(pattern, replacement);
        }
      }
      return null;
    },
  },
  {
    name: 'boolean-operator',
    description: 'Changes boolean operators',
    apply: (src) => {
      if (src.includes('&&')) return src.replace(/&&/g, '||');
      if (src.includes('||')) return src.replace(/\|\|/g, '&&');
      return null;
    },
  },
  {
    name: 'negate-condition',
    description: 'Negates a boolean condition',
    apply: (src) => {
      if (src.includes('return true')) return src.replace(/return true/g, 'return false');
      if (src.includes('return false')) return src.replace(/return false/g, 'return true');
      return null;
    },
  },
  {
    name: 'string-literal',
    description: 'Changes string literals',
    apply: (src) => {
      const match = src.match(/(["'`])([^"'`]+)\1/);
      if (match) {
        const newValue = match[2] === 'x' ? 'y' : 'x';
        return src.replace(match[0], `${match[1]}${newValue}${match[1]}`);
      }
      return null;
    },
  },
];

/**
 * Runs mutation testing on source code with a test runner.
 */
export async function runMutationTest(
  sourceCode: string,
  testRunner: (code: string) => Promise<{ passed: boolean; error?: string }>,
  operators: MutationOperator[] = MUTATION_OPERATORS,
): Promise<MutationTestReport> {
  const results: MutationResult[] = [];
  const lines = sourceCode.split('\n');

  for (const operator of operators) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const mutated = operator.apply(line);
      if (mutated === null || mutated === line) continue;

      const mutatedLines = [...lines];
      mutatedLines[i] = mutated;
      const mutatedCode = mutatedLines.join('\n');

      try {
        const testResult = await testRunner(mutatedCode);
        results.push({
          mutatedCode,
          killed: !testResult.passed,
          operator: operator.name,
          originalLine: line,
          mutatedLine: mutated,
          lineNumber: i + 1,
          failureMessage: testResult.error,
        });
      } catch (error) {
        results.push({
          mutatedCode,
          killed: false,
          operator: operator.name,
          originalLine: line,
          mutatedLine: mutated,
          lineNumber: i + 1,
          failureMessage: (error as Error).message,
        });
      }
    }
  }

  const killed = results.filter((r) => r.killed).length;
  const survived = results.filter((r) => !r.killed && r.failureMessage === undefined).length;
  const errored = results.filter((r) => !r.killed && r.failureMessage !== undefined).length;
  const score = results.length > 0 ? (killed / results.length) * 100 : 0;

  const summary = `Mutation score: ${score.toFixed(1)}% (${killed}/${results.length} mutations killed)` +
    ` — ${survived} survived, ${errored} errored`;

  return {
    totalMutations: results.length,
    killed,
    survived,
    errored,
    score: Math.round(score * 10) / 10,
    results,
    summary,
  };
}

export { ValidationError };
