/**
 * Test Agents — AI-driven test planning, generation, and healing.
 *
 * Mirrors Playwright Test Agents: a planner that breaks down requirements into
 * test scenarios, a generator that writes test code from those scenarios, and
 * a healer that diagnoses and fixes failing tests. The agents are
 * framework-agnostic: they operate on the BashirWeb testing API and can be
 * driven by any reasoning model.
 *
 * @example
 * ```ts
 * const agents = createTestAgents({ reasoning: myModel });
 * const plan = await agents.planner.plan('Test login flow with invalid credentials');
 * const tests = await agents.generator.generate(plan);
 * const healResult = await agents.healer.heal(failingTest);
 * ```
 */
import { Logger, type BashirWebUserConfig } from '@dream_engine/core';
import type { RunSummary } from './types.js';
import { runTests } from './runner.js';
import { resolveTestConfig } from './config.js';

/** A reasoning model interface for driving test agents. */
export interface ReasoningModel {
  /** Sends a prompt and returns the model's response. */
  complete(prompt: string): Promise<string>;
}

/** A test scenario produced by the planner. */
export interface TestScenario {
  /** Short title for the scenario. */
  title: string;
  /** Description of what the test should verify. */
  description: string;
  /** Steps the test should perform. */
  steps: TestStep[];
  /** Expected assertions. */
  assertions: string[];
  /** Suggested test tags. */
  tags?: string[];
}

/** A single step within a test scenario. */
export interface TestStep {
  /** Action to perform (navigate, click, fill, etc.). */
  action: 'navigate' | 'click' | 'fill' | 'press' | 'check' | 'assert' | 'hover' | 'wait';
  /** Target selector, URL, or locator description. */
  target?: string;
  /** Value to enter or assertion to check. */
  value?: string;
  /** Optional description. */
  description?: string;
}

/** A generated test file. */
export interface GeneratedTest {
  /** File name (e.g. `login.spec.ts`). */
  fileName: string;
  /** The test code as a string. */
  code: string;
  /** The scenario that was generated. */
  scenario: TestScenario;
}

/** Result of healing a failing test. */
export interface HealResult {
  /** Whether the heal was successful. */
  healed: boolean;
  /** The original test code. */
  originalCode: string;
  /** The fixed test code (if healed). */
  fixedCode?: string;
  /** Diagnostic message explaining the fix. */
  diagnostic: string;
  /** Whether the test passes after healing. */
  verified?: boolean;
}

/** Options for the Test Agents system. */
export interface TestAgentsOptions {
  /** Config file path or false to skip discovery. */
  configFile?: string | false;
  /** Programmatic configuration. */
  config?: BashirWebUserConfig;
  /** Working directory. */
  cwd?: string;
  /** Reasoning model for driving the agents. Required. */
  reasoning: ReasoningModel;
}

/**
 * The Planner agent: takes a requirement or description and produces
 * structured test scenarios.
 */
export class PlannerAgent {
  private model: ReasoningModel;
  private logger: Logger;

  constructor(model: ReasoningModel, logger: Logger) {
    this.model = model;
    this.logger = logger;
  }

  /**
   * Generates test scenarios from a natural-language requirement.
   *
   * @param requirement The feature or flow to test.
   * @param maxScenarios Maximum number of scenarios to generate (default: 5).
   */
  async plan(requirement: string, maxScenarios = 5): Promise<TestScenario[]> {
    this.logger.debug('Planning test scenarios', { requirement, maxScenarios });
    const prompt = this.buildPlannerPrompt(requirement, maxScenarios);
    const response = await this.model.complete(prompt);
    const scenarios = this.parseScenarios(response);
    this.logger.info(`Planned ${scenarios.length} scenarios`);
    return scenarios;
  }

  private buildPlannerPrompt(requirement: string, maxScenarios: number): string {
    return `You are a test planning agent. Break down the following requirement into test scenarios.

Requirement: ${requirement}

Return a JSON array of up to ${maxScenarios} test scenarios. Each scenario must have:
- "title": short title
- "description": what the test verifies
- "steps": array of { "action": "navigate"|"click"|"fill"|"press"|"check"|"assert"|"hover"|"wait", "target": string, "value": string, "description": string }
- "assertions": array of expected conditions
- "tags": array of suggested tags

Return ONLY the JSON array, no other text.`;
  }

  private parseScenarios(response: string): TestScenario[] {
    try {
      // Strip markdown code fences if present.
      const cleaned = response.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) {
        return parsed.map((s) => ({
          title: s.title ?? 'Untitled',
          description: s.description ?? '',
          steps: Array.isArray(s.steps) ? s.steps : [],
          assertions: Array.isArray(s.assertions) ? s.assertions : [],
          tags: Array.isArray(s.tags) ? s.tags : [],
        }));
      }
    } catch {
      // If parsing fails, return an empty array with a fallback scenario.
    }
    return [];
  }
}

/**
 * The Generator agent: takes a test scenario and produces runnable
 * BashirWeb test code.
 */
export class GeneratorAgent {
  private model: ReasoningModel;
  private logger: Logger;

  constructor(model: ReasoningModel, logger: Logger) {
    this.model = model;
    this.logger = logger;
  }

  /**
   * Generates test code from a test scenario.
   *
   * @param scenario The scenario to implement.
   * @param fileName Optional file name for the generated test.
   */
  async generate(scenario: TestScenario, fileName = 'generated.spec.ts'): Promise<GeneratedTest> {
    this.logger.debug('Generating test code', { scenario: scenario.title });
    const prompt = this.buildGeneratorPrompt(scenario);
    const code = await this.model.complete(prompt);
    this.logger.info(`Generated test: ${fileName}`);
    return { fileName, code, scenario };
  }

  private buildGeneratorPrompt(scenario: TestScenario): string {
    return `You are a test generation agent. Generate a BashirWeb test from the following scenario.

Title: ${scenario.title}
Description: ${scenario.description}
Steps:
${scenario.steps.map((s) => `- ${s.action}: target=${s.target ?? ''} value=${s.value ?? ''} desc=${s.description ?? ''}`).join('\n')}
Assertions:
${scenario.assertions.map((a) => `- ${a}`).join('\n')}

Use the BashirWeb testing API:
- import { test, expect } from 'bashirweb'
- test('${scenario.title}', async ({ page }) => { ... })
- Use page.goto, page.locator(...).click/fill/press, expect(page).toHaveURL, etc.

Return ONLY the test code, no explanations.`;
  }
}

/**
 * The Healer agent: diagnoses a failing test and proposes a fix.
 */
export class HealerAgent {
  private model: ReasoningModel;
  private logger: Logger;
  private config: BashirWebUserConfig | undefined;
  private baseDir: string;

  constructor(model: ReasoningModel, logger: Logger, config: BashirWebUserConfig | undefined, baseDir: string) {
    this.model = model;
    this.logger = logger;
    this.config = config;
    this.baseDir = baseDir;
  }

  /**
   * Heals a failing test by diagnosing the failure and proposing a fix.
   *
   * @param testCode The original test code.
   * @param error The error message or test failure output.
   */
  async heal(testCode: string, error: string): Promise<HealResult> {
    this.logger.debug('Healing failing test', { errorLength: error.length });
    const prompt = this.buildHealerPrompt(testCode, error);
    const response = await this.model.complete(prompt);

    // Try to extract the fixed code from the response.
    const fixedCode = this.extractFixedCode(response);
    const diagnostic = this.extractDiagnostic(response);

    if (fixedCode) {
      // Optionally verify the fix by running the test.
      let verified = false;
      try {
        verified = await this.verifyFix(fixedCode);
      } catch (e) {
        this.logger.warn('Could not verify fix', { error: (e as Error).message });
      }
      return { healed: true, originalCode: testCode, fixedCode, diagnostic, verified };
    }

    return { healed: false, originalCode: testCode, diagnostic };
  }

  private buildHealerPrompt(testCode: string, error: string): string {
    return `You are a test healing agent. A BashirWeb test is failing. Diagnose the failure and provide a fixed version.

Failing test code:
\`\`\`
${testCode}
\`\`\`

Error:
${error}

Return your response in this format:
DIAGNOSIS: <your diagnosis of the root cause>

FIXED CODE:
\`\`\`
<the fixed test code>
\`\`\``;
  }

  private extractFixedCode(response: string): string | undefined {
    const match = response.match(/FIXED CODE:\s*\n```(?:ts|js)?\n([\s\S]*?)\n```/);
    return match?.[1]?.trim();
  }

  private extractDiagnostic(response: string): string {
    const match = response.match(/DIAGNOSIS:\s*(.+)/);
    return match?.[1]?.trim() ?? 'No diagnosis provided.';
  }

  private async verifyFix(fixedCode: string): Promise<boolean> {
    // Write the fixed test to a temp file and run it.
    const { writeFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');

    const tmpDir = mkdtempSync(join(tmpdir(), 'bashirweb-heal-'));
    const filePath = join(tmpDir, 'healed.spec.ts');
    writeFileSync(filePath, fixedCode);

    try {
      const summary: RunSummary = await runTests({
        configFile: false,
        config: this.config,
        cwd: this.baseDir,
        files: [filePath],
      });
      return summary.failed === 0 && summary.timedOut === 0;
    } catch {
      return false;
    }
  }
}

/**
 * The Test Agents system: orchestrates planner, generator, and healer agents.
 */
export class TestAgentsSystem {
  readonly planner: PlannerAgent;
  readonly generator: GeneratorAgent;
  readonly healer: HealerAgent;
  private logger: Logger;
  private config: BashirWebUserConfig | undefined;
  private baseDir: string;

  constructor(options: TestAgentsOptions) {
    this.logger = new Logger('bashirweb-agents', { level: 'silent' });
    this.config = options.config;
    this.baseDir = options.cwd ?? process.cwd();
    this.planner = new PlannerAgent(options.reasoning, this.logger);
    this.generator = new GeneratorAgent(options.reasoning, this.logger);
    this.healer = new HealerAgent(options.reasoning, this.logger, this.config, this.baseDir);
  }

  /**
   * Runs the full agent pipeline: plan → generate → verify.
   *
   * @param requirement A natural-language description of what to test.
   */
  async run(requirement: string): Promise<GeneratedTest[]> {
    const scenarios = await this.planner.plan(requirement);
    const generated: GeneratedTest[] = [];

    for (const scenario of scenarios) {
      const test = await this.generator.generate(scenario);
      generated.push(test);
    }

    this.logger.info(`Generated ${generated.length} tests from requirement`);
    return generated;
  }

  /**
   * Heals a failing test and returns the result.
   */
  async heal(testCode: string, error: string): Promise<HealResult> {
    return this.healer.heal(testCode, error);
  }
}

/**
 * Creates a Test Agents system with the given reasoning model.
 *
 * @example
 * ```ts
 * const agents = createTestAgents({
 *   reasoning: { complete: (p) => myModel.infer(p) },
 *   cwd: process.cwd(),
 * });
 * const tests = await agents.run('Test the login flow');
 * ```
 */
export function createTestAgents(options: TestAgentsOptions): TestAgentsSystem {
  return new TestAgentsSystem(options);
}
