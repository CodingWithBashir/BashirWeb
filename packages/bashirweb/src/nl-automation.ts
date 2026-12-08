/**
 * Natural Language Automation — converts natural language descriptions
 * into executable BashirWeb workflows.
 *
 * Takes a plain-English description of what to do (e.g., "log in, go to
 * dashboard, screenshot the stats") and generates a structured workflow
 * using the local AI model.
 */

import { ValidationError } from '@dream_engine/core';
import type { LocalModelClient } from '@dream_engine/agent';

export interface NlWorkflowStep {
  action: 'navigate' | 'click' | 'fill' | 'check' | 'select' | 'wait' | 'screenshot' | 'extract' | 'assert' | 'hover' | 'press' | 'scroll';
  target: string;
  data?: Record<string, string>;
  description: string;
}

export interface NlWorkflow {
  name: string;
  description: string;
  steps: NlWorkflowStep[];
  /** Generated workflow JSON. */
  workflow: {
    name: string;
    steps: Array<{ id: string; action: string; url?: string; target?: string; format?: string; path?: string }>;
  };
}

export interface NlAutomationOptions {
  model: LocalModelClient;
  modelName?: string;
  /** Maximum steps. Default 20. */
  maxSteps?: number;
}

const PROMPT = `You are a browser automation expert. Convert the following natural language description into a structured workflow.

Description: {description}

Respond with JSON only:
{{
  "name": "workflow name",
  "steps": [
    {{
      "action": "navigate|click|fill|check|select|wait|screenshot|extract|assert|hover|press|scroll",
      "target": "url or element description",
      "data": {{"value": "..."}},
      "description": "what this step does"
    }}
  ]
}}

Generate at most {maxSteps} steps. Be precise about targets and values.`;

/**
 * Converts a natural language description into a workflow.
 */
export async function parseNaturalLanguage(
  description: string,
  options: NlAutomationOptions,
): Promise<NlWorkflow> {
  if (!description.trim()) throw new ValidationError('Description must not be empty');

  const maxSteps = options.maxSteps ?? 20;
  const prompt = PROMPT.replace('{description}', description).replace('{maxSteps}', String(maxSteps));

  const response = await options.model.complete(prompt, { temperature: 0.2 });
  if (!response) throw new ValidationError('Model returned empty response');
  const responseText = typeof response === 'string' ? response : JSON.stringify(response);

  const jsonMatch = responseText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new ValidationError('Model did not return valid JSON');

  const parsed = JSON.parse(jsonMatch[0]);

  const steps: NlWorkflowStep[] = parsed.steps ?? [];

  const workflow: NlWorkflow = {
    name: parsed.name ?? `Workflow: ${description.slice(0, 40)}`,
    description,
    steps,
    workflow: {
      name: parsed.name ?? `Workflow: ${description.slice(0, 40)}`,
      steps: steps.map((step, i) => {
        const actionMap: Record<string, string> = {
          navigate: 'goto',
          click: 'click',
          fill: 'fill',
          check: 'check',
          select: 'select',
          wait: 'waitFor',
          screenshot: 'screenshot',
          extract: 'extract',
          assert: 'assert',
          hover: 'hover',
          press: 'press',
          scroll: 'scroll',
        };
        const workflowAction = actionMap[step.action] ?? step.action;
        return {
          id: `step-${i + 1}`,
          action: workflowAction,
          target: step.target,
          url: step.action === 'navigate' ? step.target : undefined,
          format: step.action === 'extract' ? 'markdown' : undefined,
          path: step.action === 'screenshot' ? `screenshot-${i + 1}.png` : undefined,
        };
      }),
    },
  };

  return workflow;
}

export { ValidationError };
