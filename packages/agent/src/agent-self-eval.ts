/**
 * Agent Self-Evaluation — after completing a task, the agent evaluates its
 * own performance, identifies mistakes, and adjusts its approach.
 */

import { ValidationError } from '@dream_engine/core';
import type { LocalModelClient } from '@dream_engine/agent';

export interface SelfEvaluation {
  /** Whether the task was completed successfully. */
  success: boolean;
  /** Overall quality score 0–100. */
  qualityScore: number;
  /** What the agent did well. */
  strengths: string[];
  /** What went wrong or could be improved. */
  weaknesses: string[];
  /** Specific mistakes made. */
  mistakes: string[];
  /** Adjustments for next time. */
  adjustments: string[];
  /** Whether the agent should retry with adjustments. */
  shouldRetry: boolean;
}

export interface SelfEvalOptions {
  model: LocalModelClient;
  modelName?: string;
}

const PROMPT = `You are evaluating your own performance on a completed task.

Task: {task}
Result: {result}

Evaluate your performance honestly. Respond with JSON:
{{
  "success": true|false,
  "qualityScore": 0-100,
  "strengths": ["..."],
  "weaknesses": ["..."],
  "mistakes": ["..."],
  "adjustments": ["..."],
  "shouldRetry": true|false
}}

Be critical and specific. If the task failed, identify exactly what went wrong.`;

/**
 * Evaluates an agent's task completion.
 */
export async function evaluateSelf(
  task: string,
  result: string,
  options: SelfEvalOptions,
): Promise<SelfEvaluation> {
  if (!task.trim()) throw new ValidationError('Task must not be empty');

  const prompt = PROMPT.replace('{task}', task).replace('{result}', result);
  const response = await options.model.complete(prompt, { temperature: 0.1 });
  if (!response) throw new ValidationError('Model returned empty response');
  const responseText = typeof response === 'string' ? response : JSON.stringify(response);

  const jsonMatch = responseText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new ValidationError('Model did not return valid JSON');

  const parsed = JSON.parse(jsonMatch[0]);
  return {
    success: parsed.success ?? false,
    qualityScore: parsed.qualityScore ?? 0,
    strengths: parsed.strengths ?? [],
    weaknesses: parsed.weaknesses ?? [],
    mistakes: parsed.mistakes ?? [],
    adjustments: parsed.adjustments ?? [],
    shouldRetry: parsed.shouldRetry ?? false,
  };
}

export { ValidationError };
