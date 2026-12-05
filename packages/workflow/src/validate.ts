import { isPlainObject, type SchemaIssue } from '@dream_engine/core';
import type { Condition, WorkflowDefinition, WorkflowStep } from './types.js';

export const ACTION_TYPES = [
  'navigate',
  'back',
  'forward',
  'reload',
  'click',
  'hover',
  'type',
  'fill',
  'select',
  'check',
  'uncheck',
  'press',
  'fillForm',
  'scroll',
  'wait',
  'inspect',
  'extract',
  'screenshot',
  'download',
  'upload',
  'newTab',
  'switchTab',
  'closeTab',
] as const;
export const CONTROL_TYPES = ['if', 'repeat', 'retry', 'checkpoint', 'verify', 'set', 'log'] as const;
const ALL_TYPES = new Set<string>([...ACTION_TYPES, ...CONTROL_TYPES]);
const ELEMENT_TYPES = new Set(['click', 'hover', 'type', 'fill', 'select', 'check', 'uncheck', 'download', 'upload']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const WORKFLOW_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const BASE_KEYS = ['id', 'name', 'timeout', 'retry', 'continueOnError', 'saveAs', 'requireApproval', 'type'];
const STEP_KEYS: Record<string, string[]> = {
  navigate: ['url', 'waitUntil'],
  back: [],
  forward: [],
  reload: [],
  click: ['target', 'selector', 'button', 'clickCount'],
  hover: ['target', 'selector'],
  type: ['target', 'selector', 'text', 'delay'],
  fill: ['target', 'selector', 'value', 'sensitive'],
  select: ['target', 'selector', 'value'],
  check: ['target', 'selector'],
  uncheck: ['target', 'selector'],
  press: ['target', 'selector', 'key'],
  fillForm: ['data', 'form'],
  scroll: ['to', 'by', 'selector'],
  wait: ['selector', 'text', 'url', 'time', 'networkIdle', 'state'],
  inspect: ['limit'],
  extract: ['format', 'selector', 'mainContent'],
  screenshot: ['fullPage', 'selector', 'path'],
  download: ['target', 'selector'],
  upload: ['target', 'selector', 'files'],
  newTab: ['url'],
  switchTab: ['index', 'urlContains'],
  closeTab: ['index'],
  if: ['condition', 'then', 'else'],
  repeat: ['times', 'while', 'maxIterations', 'steps'],
  retry: ['attempts', 'delay', 'steps'],
  checkpoint: [],
  verify: ['condition', 'message'],
  set: ['variable', 'value'],
  log: ['message'],
};

export const LIMITS = { maxRepeat: 1000, maxRetryAttempts: 10, maxSteps: 100_000, maxTimeout: 24 * 3600_000, maxDepth: 10 } as const;

export interface ValidationResult {
  valid: boolean;
  issues: SchemaIssue[];
}

function str(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function validateTarget(v: unknown, path: string, issues: SchemaIssue[]): void {
  if (typeof v === 'string') {
    if (!v.trim()) issues.push({ path, message: 'target must not be empty' });
    return;
  }
  if (!isPlainObject(v) || !str(v['text'])) issues.push({ path, message: 'target must be a string or { text, role?, exact?, within?, near?, index? }' });
}

function validateElement(step: Record<string, unknown>, path: string, issues: SchemaIssue[], required: boolean): void {
  const has = step['target'] !== undefined || step['selector'] !== undefined;
  if (step['target'] !== undefined && step['selector'] !== undefined) issues.push({ path, message: 'use either target or selector, not both' });
  if (required && !has) issues.push({ path, message: `${String(step['type'])} requires target or selector` });
  if (step['target'] !== undefined) validateTarget(step['target'], `${path}.target`, issues);
  if (step['selector'] !== undefined && !str(step['selector'])) issues.push({ path: `${path}.selector`, message: 'selector must be a non-empty string' });
}

export function validateCondition(c: unknown, path: string, issues: SchemaIssue[], depth = 0): void {
  if (!isPlainObject(c)) {
    issues.push({ path, message: 'condition must be an object' });
    return;
  }
  if (depth > LIMITS.maxDepth) {
    issues.push({ path, message: 'condition nesting is too deep' });
    return;
  }
  const keys = Object.keys(c);
  const known = ['exists', 'textContains', 'urlMatches', 'titleContains', 'variable', 'all', 'any', 'not'];
  for (const k of keys) if (!known.includes(k)) issues.push({ path: `${path}.${k}`, message: 'unknown condition key' });
  if (keys.length !== 1) issues.push({ path, message: 'condition must have exactly one predicate (combine with all/any/not)' });
  const cond = c as Condition;
  if (cond.exists !== undefined) {
    if (!isPlainObject(cond.exists)) issues.push({ path: `${path}.exists`, message: 'exists must be { target } or { selector }' });
    else validateElement(cond.exists as Record<string, unknown>, `${path}.exists`, issues, true);
  }
  for (const k of ['textContains', 'urlMatches', 'titleContains'] as const)
    if (cond[k] !== undefined && !str(cond[k])) issues.push({ path: `${path}.${k}`, message: `${k} must be a non-empty string` });
  if (cond.variable !== undefined && (!isPlainObject(cond.variable) || !str(cond.variable.path)))
    issues.push({ path: `${path}.variable`, message: 'variable must be { path, equals?|notEquals?|exists?|greaterThan?|lessThan? }' });
  for (const k of ['all', 'any'] as const) {
    const list = cond[k];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length === 0) issues.push({ path: `${path}.${k}`, message: `${k} must be a non-empty array` });
    else list.forEach((x, i) => validateCondition(x, `${path}.${k}[${i}]`, issues, depth + 1));
  }
  if (cond.not !== undefined) validateCondition(cond.not, `${path}.not`, issues, depth + 1);
}

function validateSteps(steps: unknown, path: string, issues: SchemaIssue[], ids: Set<string>, depth: number, def: WorkflowDefinition): void {
  if (!Array.isArray(steps)) {
    issues.push({ path, message: 'steps must be an array' });
    return;
  }
  if (depth > LIMITS.maxDepth) {
    issues.push({ path, message: `control-flow nesting exceeds ${LIMITS.maxDepth} levels` });
    return;
  }
  steps.forEach((raw, i) => validateStep(raw, `${path}[${i}]`, issues, ids, depth, def));
}

function validateStep(raw: unknown, path: string, issues: SchemaIssue[], ids: Set<string>, depth: number, def: WorkflowDefinition): void {
  if (!isPlainObject(raw)) {
    issues.push({ path, message: 'step must be an object' });
    return;
  }
  const step = raw;
  const type = step['type'];
  if (typeof type !== 'string' || !ALL_TYPES.has(type)) {
    issues.push({ path: `${path}.type`, message: `unknown step type ${JSON.stringify(type)}; expected one of ${[...ALL_TYPES].join(', ')}` });
    return;
  }
  const allowed = new Set([...BASE_KEYS, ...(STEP_KEYS[type] ?? [])]);
  for (const k of Object.keys(step)) if (!allowed.has(k)) issues.push({ path: `${path}.${k}`, message: `unknown property for ${type} step` });
  if (step['id'] !== undefined) {
    if (typeof step['id'] !== 'string' || !ID_RE.test(step['id'])) issues.push({ path: `${path}.id`, message: 'id must match /^[A-Za-z0-9_-]{1,64}$/' });
    else if (ids.has(step['id'])) issues.push({ path: `${path}.id`, message: `duplicate step id "${step['id']}"` });
    else ids.add(step['id']);
  }
  if (
    step['timeout'] !== undefined &&
    !(Number.isInteger(step['timeout']) && (step['timeout'] as number) > 0 && (step['timeout'] as number) <= LIMITS.maxTimeout)
  )
    issues.push({ path: `${path}.timeout`, message: 'timeout must be a positive integer (ms)' });
  if (step['saveAs'] !== undefined && !(typeof step['saveAs'] === 'string' && ID_RE.test(step['saveAs'])))
    issues.push({ path: `${path}.saveAs`, message: 'saveAs must be a simple identifier' });
  if (step['retry'] !== undefined) {
    const r = step['retry'];
    if (!isPlainObject(r) || !Number.isInteger(r['attempts']) || (r['attempts'] as number) < 1 || (r['attempts'] as number) > LIMITS.maxRetryAttempts)
      issues.push({ path: `${path}.retry`, message: `retry.attempts must be an integer 1-${LIMITS.maxRetryAttempts}` });
  }
  if (ELEMENT_TYPES.has(type)) validateElement(step, path, issues, true);
  if (type === 'press') validateElement(step, path, issues, false);
  const need = (key: string, check: (v: unknown) => boolean, message: string) => {
    if (!check(step[key])) issues.push({ path: `${path}.${key}`, message });
  };
  switch (type) {
    case 'navigate':
      need('url', str, 'url is required');
      break;
    case 'type':
      need('text', (v) => typeof v === 'string', 'text is required');
      break;
    case 'fill':
      need('value', (v) => typeof v === 'string', 'value must be a string');
      break;
    case 'select':
      need('value', (v) => typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string')), 'value must be a string or string[]');
      break;
    case 'press':
      need('key', str, 'key is required');
      break;
    case 'fillForm':
      need('data', (v) => isPlainObject(v) && Object.keys(v).length > 0, 'data must be a non-empty object');
      break;
    case 'wait': {
      const preds = ['selector', 'text', 'url', 'time', 'networkIdle'].filter((k) => step[k] !== undefined);
      if (preds.length !== 1) issues.push({ path, message: 'wait requires exactly one of selector, text, url, time, networkIdle' });
      if (step['time'] !== undefined && !(typeof step['time'] === 'number' && step['time'] >= 0 && step['time'] <= 300_000))
        issues.push({ path: `${path}.time`, message: 'time must be 0-300000 ms' });
      break;
    }
    case 'upload':
      need('files', (v) => str(v) || (Array.isArray(v) && v.length > 0 && v.every(str)), 'files must be a path or non-empty array of paths');
      if (!def.permissions?.uploads) issues.push({ path, message: 'upload steps require permissions.uploads = true' });
      break;
    case 'download':
      if (!def.permissions?.downloads) issues.push({ path, message: 'download steps require permissions.downloads = true' });
      break;
    case 'if':
      validateCondition(step['condition'], `${path}.condition`, issues);
      validateSteps(step['then'], `${path}.then`, issues, ids, depth + 1, def);
      if (step['else'] !== undefined) validateSteps(step['else'], `${path}.else`, issues, ids, depth + 1, def);
      break;
    case 'repeat': {
      const times = step['times'];
      const hasWhile = step['while'] !== undefined;
      if ((times === undefined) === !hasWhile) issues.push({ path, message: 'repeat requires exactly one of times or while' });
      if (times !== undefined && !(Number.isInteger(times) && (times as number) >= 0 && (times as number) <= LIMITS.maxRepeat))
        issues.push({ path: `${path}.times`, message: `times must be an integer 0-${LIMITS.maxRepeat}` });
      if (hasWhile) {
        validateCondition(step['while'], `${path}.while`, issues);
        const mi = step['maxIterations'];
        if (!(Number.isInteger(mi) && (mi as number) >= 1 && (mi as number) <= LIMITS.maxRepeat))
          issues.push({ path: `${path}.maxIterations`, message: `while-loops require maxIterations (1-${LIMITS.maxRepeat}) to prevent infinite loops` });
      }
      validateSteps(step['steps'], `${path}.steps`, issues, ids, depth + 1, def);
      break;
    }
    case 'retry':
      need(
        'attempts',
        (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= LIMITS.maxRetryAttempts,
        `attempts must be an integer 1-${LIMITS.maxRetryAttempts}`,
      );
      validateSteps(step['steps'], `${path}.steps`, issues, ids, depth + 1, def);
      break;
    case 'checkpoint':
      if (depth > 0) issues.push({ path, message: 'checkpoint steps are only allowed at the top level' });
      break;
    case 'verify':
      validateCondition(step['condition'], `${path}.condition`, issues);
      break;
    case 'set':
      need('variable', (v) => typeof v === 'string' && ID_RE.test(v), 'variable must be a simple identifier');
      break;
    case 'log':
      need('message', (v) => typeof v === 'string', 'message is required');
      break;
    default:
      break;
  }
}

/** Validates a workflow definition, returning every issue with its JSON path. */
export function validateWorkflow(input: unknown): ValidationResult {
  const issues: SchemaIssue[] = [];
  if (!isPlainObject(input)) return { valid: false, issues: [{ path: '', message: 'workflow must be an object' }] };
  const def = input as unknown as WorkflowDefinition;
  const known = ['id', 'name', 'description', 'version', 'inputs', 'permissions', 'timeout', 'stepTimeout', 'maxSteps', 'steps'];
  for (const k of Object.keys(input)) if (!known.includes(k)) issues.push({ path: k, message: 'unknown property' });
  if (def.id !== undefined && !(typeof def.id === 'string' && WORKFLOW_ID_RE.test(def.id)))
    issues.push({ path: 'id', message: 'id must match /^[A-Za-z0-9_.-]{1,128}$/' });
  if (!str(def.name)) issues.push({ path: 'name', message: 'name is required' });
  if (def.version !== undefined && !(Number.isInteger(def.version) && def.version >= 1))
    issues.push({ path: 'version', message: 'version must be a positive integer' });
  for (const k of ['timeout', 'stepTimeout'] as const) {
    if (def[k] !== undefined && !(Number.isInteger(def[k]) && def[k]! > 0 && def[k]! <= LIMITS.maxTimeout))
      issues.push({ path: k, message: `${k} must be a positive integer (ms)` });
  }
  if (def.maxSteps !== undefined && !(Number.isInteger(def.maxSteps) && def.maxSteps >= 1 && def.maxSteps <= LIMITS.maxSteps))
    issues.push({ path: 'maxSteps', message: `maxSteps must be 1-${LIMITS.maxSteps}` });
  if (def.inputs !== undefined) {
    if (!isPlainObject(def.inputs)) issues.push({ path: 'inputs', message: 'inputs must be an object' });
    else
      for (const [name, spec] of Object.entries(def.inputs)) {
        if (!ID_RE.test(name)) issues.push({ path: `inputs.${name}`, message: 'input names must be simple identifiers' });
        if (!isPlainObject(spec) || !['string', 'number', 'boolean'].includes(String((spec as { type?: unknown }).type)))
          issues.push({ path: `inputs.${name}.type`, message: 'type must be string, number or boolean' });
      }
  }
  if (def.permissions !== undefined) {
    if (!isPlainObject(def.permissions)) issues.push({ path: 'permissions', message: 'permissions must be an object' });
    else if (def.permissions.allowedDomains !== undefined && !(Array.isArray(def.permissions.allowedDomains) && def.permissions.allowedDomains.every(str)))
      issues.push({ path: 'permissions.allowedDomains', message: 'allowedDomains must be an array of host names' });
  }
  if (!Array.isArray(def.steps) || def.steps.length === 0) issues.push({ path: 'steps', message: 'steps must be a non-empty array' });
  else validateSteps(def.steps, 'steps', issues, new Set(), 0, def);
  return { valid: issues.length === 0, issues };
}

/** Walks every step (depth-first) with its path. */
export function walkSteps(steps: WorkflowStep[], visit: (step: WorkflowStep, path: string) => void, prefix = ''): void {
  steps.forEach((s, i) => {
    const p = prefix ? `${prefix}.${i}` : String(i);
    visit(s, p);
    if (s.type === 'if') {
      walkSteps(s.then, visit, `${p}.then`);
      if (s.else) walkSteps(s.else, visit, `${p}.else`);
    } else if (s.type === 'repeat' || s.type === 'retry') walkSteps(s.steps, visit, `${p}.steps`);
  });
}
