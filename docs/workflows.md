# Workflows

Workflows are JSON documents describing browser tasks. They are validated before running, executed step by step with timeouts and cancellation, recorded in a history, and can resume from checkpoints. They are deterministic: no step involves a model.

```ts
import { BashirWeb, type WorkflowDefinition } from 'bashirweb';

const workflow: WorkflowDefinition = {
  id: 'docs-search',
  name: 'Search the docs',
  inputs: { query: { type: 'string', required: true } },
  permissions: { allowedDomains: ['docs.example.com'] },
  steps: [
    { type: 'navigate', url: 'https://docs.example.com' },
    { type: 'fill', target: 'Search', value: '{{inputs.query}}' },
    { type: 'press', key: 'Enter' },
    { type: 'wait', selector: '.results' },
    { id: 'results', type: 'extract', selector: '.results', format: 'markdown', saveAs: 'results' },
  ],
};

const bw = await new BashirWeb().initialize();
const check = bw.workflows.validate(workflow);
if (!check.valid) throw new Error(check.issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
const run = await bw.workflows.run(workflow, { inputs: { query: 'webhooks' } });
console.log(run.status, run.vars['results']);
await bw.shutdown();
```

## Definition

| Field                 | Description                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | Stable id (letters, digits, `_`, `-`, `.`). Required to save and run by id.                                                                                                  |
| `name`, `description` | Human-readable metadata.                                                                                                                                                     |
| `version`             | Managed by the store: saving a changed definition increments it, and saving an identical one is a no-op.                                                                     |
| `inputs`              | `{ name: { type: 'string' \| 'number' \| 'boolean', required?, default?, description?, sensitive? } }`. Inputs are type-checked and coerced (`"5"` becomes `5` for numbers). |
| `permissions`         | `downloads` and `uploads` (both default `false`), and `allowedDomains` (navigation restricted to these hosts and their subdomains).                                          |
| `timeout`             | Whole-run timeout, default 10 minutes. Overridable per run with `{ timeout }`.                                                                                               |
| `stepTimeout`         | Default per-step timeout, default 30 s.                                                                                                                                      |
| `maxSteps`            | Hard cap on executed steps, default 1000. Protects against runaway loops.                                                                                                    |
| `steps`               | The step list.                                                                                                                                                               |

Every step accepts `id`, `name`, `timeout`, `retry: { attempts, delay }`, `continueOnError`, `saveAs` and `requireApproval`.

## Step types

| Step                              | Fields                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| `navigate`                        | `url`, `waitUntil`                                                                              |
| `back`, `forward`, `reload`       | none                                                                                            |
| `click`                           | `target` or `selector`, `button`, `clickCount`                                                  |
| `hover`                           | `target` or `selector`                                                                          |
| `type`                            | `target` or `selector`, `text`, `delay`                                                         |
| `fill`                            | `target` or `selector`, `value`, `sensitive`                                                    |
| `select`                          | `target` or `selector`, `value` (string or list)                                                |
| `check`, `uncheck`                | `target` or `selector`                                                                          |
| `press`                           | `key`, optional `target` or `selector`                                                          |
| `fillForm`                        | `data`, `form`                                                                                  |
| `scroll`                          | `to: 'top' \| 'bottom' \| {x,y}`, `by: {x,y}`, `selector`                                       |
| `wait`                            | `selector` + `state`, `text`, `url`, `time`, `networkIdle`                                      |
| `inspect`                         | `limit`. Output: interactive elements                                                           |
| `extract`                         | `format` (`text`, `markdown`, `html`, `json`), `selector`, `mainContent`                        |
| `screenshot`                      | `fullPage`, `selector`, `path` (relative to `dataDir/screenshots`)                              |
| `download`                        | `target` or `selector`. Saved to `dataDir/downloads`. Needs `permissions.downloads`             |
| `upload`                          | `target` or `selector`, `files`. Needs `permissions.uploads` and `security.uploads.allowedDirs` |
| `newTab`, `switchTab`, `closeTab` | `url`; `index` or `urlContains`; `index`                                                        |
| `if`                              | `condition`, `then`, `else`                                                                     |
| `repeat`                          | `times`, or `while` + `maxIterations` (required, at most 1000), `steps`                         |
| `retry`                           | `attempts` (at most 10), `delay`, `steps`                                                       |
| `checkpoint`                      | `name`. Top level only                                                                          |
| `verify`                          | `condition`, `message`. Fails the run when false                                                |
| `set`                             | `variable`, `value`                                                                             |
| `log`                             | `message`                                                                                       |

`target` is a [smart target](browser.md#targets): a string or `{ text, role, exact, within, near, index }`. `selector` is a CSS, Playwright or XPath selector.

### Conditions

`exists: { target | selector }`, `textContains`, `urlMatches` (substring or `/regex/flags`), `titleContains`, `variable: { path, equals | notEquals | exists | greaterThan | lessThan }`, and the combinators `all: [...]`, `any: [...]` and `not: {...}`.

### Variables

Strings may contain `{{inputs.name}}`, `{{vars.name}}` and `{{steps.<id>.output...}}`. A string that is exactly one placeholder keeps the value's type. Unresolved placeholders fail the step, and prototype-pollution paths are rejected.

## Running, cancelling, resuming

```ts fragment
const handle = await bw.workflows.start(workflow, { inputs: { query: 'x' } }); // local runtime
setTimeout(() => handle.cancel(), 5_000);
const record = await handle.done; // status: completed | failed | cancelled | timeout

if (record.status !== 'completed' && record.checkpoints.length) {
  const resumed = await bw.workflows.resume(record.runId, { inputs: { query: 'x' } });
  await resumed.done; // continues after the last checkpoint, with saved variables and page state
}
```

A checkpoint stores the variables, the next step index and the page state (URL, cookies, localStorage). `resume` restores that state in a fresh session. Use `{ fromStart: true }` to rerun a run that has no checkpoint.

## Workflows vs the agent engine

Workflows and the agent engine are both ways to drive automation, and they are complementary:

- **Workflows** are deterministic, declarative, JSON-described sequences of steps. There is no model
  involved — every step is explicit, validated before running, recorded, and resumable from
  checkpoints. Use workflows for repeatable, auditable tasks with known steps.
- **The agent engine** is model-driven: it plans a task, calls agent tools, persists task state and
  can resume. Use it when the steps are not known in advance and a model decides them. See
  [Agents](agents.md).

Both share the same safety layer: consequential actions require approval, content is treated as
untrusted, and neither bypasses access controls. A workflow can also be driven from a hosted server
as a job (`POST /v1/workflows/run`), while the agent engine runs in the local runtime.

## The WorkflowHost interface

The workflow engine is browser-agnostic: it talks to a `WorkflowHost` that implements
`execute(step)` and `evaluate(condition)`. In the local runtime, `BrowserWorkflowHost` implements
these against a real `BashirPage`. This seam means the engine can be unit-tested with a fake host,
and the same engine could be driven by a different host without changing the workflow logic.

## Safety

- Consequential steps go through the approval manager. This covers steps classified from the target text, selector steps (classified from the real element, or the form that Enter submits), and steps marked `requireApproval: true`. In `deny` mode the run fails with `APPROVAL_REQUIRED`.
- **Consequential steps are never retried**, either by a step-level `retry` or by a surrounding `retry` block once a consequential step inside it has completed.
- Loops need explicit bounds (`times`, or `while` with `maxIterations`), and `maxSteps` caps the whole run.
- `sensitive` inputs and `fill` values are replaced with `[REDACTED]` in logs, step results and stored history. Their values are not persisted, so pass them again when resuming.

## Storage, versions, import and export

```ts fragment
bw.workflows.save(workflow); // dataDir/workflows/definitions/<id>.json (keeps the last 50 versions)
bw.workflows.list(); // latest version of each workflow
bw.workflows.versions('docs-search'); // [{ version: 1, savedAt }, ...]
bw.workflows.get('docs-search', 1); // a specific version
const json = bw.workflows.export('docs-search');
bw.workflows.import(json); // validated before saving
bw.workflows.history({ workflowId: 'docs-search', limit: 20 });
bw.workflows.getRun(runId); // steps, logs, checkpoints, errors
```

From the CLI: `bashirweb workflow validate file.json`, `bashirweb workflow run file.json --input query=webhooks`, `bashirweb workflow list`, `bashirweb workflow history`. On a hosted server, `POST /v1/workflows/run` runs workflows as jobs.
