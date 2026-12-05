# Agents, tools and MCP

BashirWeb exposes its features as **tools with JSON Schema inputs and structured results**. The same tool set is available in three ways:

- in-process: `bw.agent`
- over the Model Context Protocol: `bashirweb mcp`
- over HTTP: `/v1/tools` on a hosted server

No AI model is involved in running the tools. The agent supplies the decisions, and BashirWeb executes them deterministically and safely.

> **Phase 3 — Unified Multi-Agent Orchestrator (implemented).** Agent 1 (browser operator) and Agent 2 (local computer agent) are now coordinated by a single `MultiAgentOrchestrator` (`packages/agent/src/orchestrator.ts`). It receives a natural-language objective, uses a **local-only** reasoning model to determine which agent(s) are needed (browser-only, computer-only, or both), delegates subtasks, collects results, verifies completion, and produces a synthesized report. Reasoning is **local-only** (Ollama / local OpenAI-compatible servers) — **no external AI APIs, keys, or cloud fallback**. See the [Orchestrator guide](orchestrator.md).

## Calling tools from code

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();
console.log((await bw.agent.listTools()).map((t) => t.name));

const nav = await bw.agent.call('browser_navigate', { url: 'https://example.com' });
const click = await bw.agent.call('browser_click', { target: 'More information' });
if (!click.ok) console.log(click.error?.code, click.error?.message, click.error?.details);
await bw.shutdown();
```

Every call returns an `AgentResult`:

```ts fragment
import type { SerializedError } from 'bashirweb';

interface AgentResult<T = unknown> {
  ok: boolean;
  tool: string;
  data: T | null;
  error: SerializedError | null; // { name, code, message, retryable, details } with secrets redacted
  meta: { durationMs: number };
  attachments?: Array<{ type: 'image'; mimeType: string; data: string }>; // e.g. screenshots
}
```

Tool calls never throw for tool-level failures. Invalid arguments fail with `VALIDATION_ERROR` before anything runs. An ambiguous target fails with `AMBIGUOUS_ELEMENT` and lists the candidates in `error.details`, so the agent can ask again more precisely.

## Tools

| Tool                 | Input                                                                 | Notes                                                                |
| -------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `web_search`         | `query`, `mode`, `limit`, `page`, `domains`                           | Results labeled by source                                            |
| `web_extract`        | `url`, `format`, `maxLength`                                          | Plain HTTP fetch and extraction, robots.txt respected                |
| `crawl`              | `seeds`, `maxDepth`, `maxPages`, `sameSite`, `respectRobots`, `index` | Crawls into the local index                                          |
| `browser_navigate`   | `url`, `waitUntil`, `newTab`                                          | Opens the agent's browser session on first use                       |
| `browser_snapshot`   | `mode` (`ai` default, or `default`), `selector`, `depth`              | Accessibility tree as YAML; `ai` mode adds `[ref=eN]` markers        |
| `browser_click`      | `target`, `ref` or `selector`                                         | Approval for consequential actions, also for `ref` and `selector`    |
| `browser_fill`       | `target`, `ref` or `selector`, `value`, `sensitive`                   |                                                                      |
| `browser_select`     | `target`, `ref` or `selector`, `value`                                |                                                                      |
| `browser_press`      | `key`, `target`                                                       | Enter inside a form counts as a submit and requires approval         |
| `browser_inspect`    | `limit`, `forms`                                                      | Interactive elements with roles, names and states                    |
| `browser_fill_form`  | `data`, `form`, `submit`                                              | Maps labels to fields. `submit: true` requires approval              |
| `browser_extract`    | `url`, `format`, `selector`, `mainContent`                            | From the current tab, or navigates to `url` first                    |
| `browser_screenshot` | `fullPage`, `selector`, `annotate`                                    | Returned as an image attachment                                      |
| `browser_download`   | `target`, `selector` or `url`                                         | Saved to `dataDir/downloads`, subject to `security.downloads` limits |
| `browser_tabs`       | `action: list \| switch \| close`, `index`                            |                                                                      |
| `browser_close`      | none                                                                  | Destroys the agent's browser session                                 |

`browser_snapshot` followed by a `ref` click is the most precise way for a model to act: the ref names exactly one node of the tree it just read. Refs look like `e12`, or `f1e12` inside frames, and are only valid for the latest snapshot of the tab.

Run `bw.agent.listTools()` or `bashirweb mcp` (`tools/list`) for the full schemas. Each caller (`owner`) gets its own isolated browser session. On a hosted server, the owner is the authenticated token.

### Approval

Clicks and key presses (by description, `ref` or `selector`) whose target looks consequential (purchase, payment, delete, send, submit, publish and so on; see [security](security.md#approval)) are routed to the approval manager. In the default `deny` mode the tool returns `ok: false` with `APPROVAL_REQUIRED`, and nothing happens on the page. Grant approval explicitly:

```ts fragment
bw.local.approvals.grant('purchase', 1); // allow one purchase-category action
```

or configure `security.approval.mode: 'allow'` for trusted automation. Consequential actions are never retried automatically.

## The agent engine

Beyond calling individual tools, BashirWeb has an **agent engine** that plans and executes a task
end-to-end, persisting state so it can resume after a failure or a restart. It is model-driven when a
local model is configured, and deterministic otherwise.

The engine (`AgentEngine`, obtained via `bw.agentEngine()`) runs a **task**: a goal plus a plan of
steps. Each step calls an agent tool. The engine records an **audit log** entry for every step.

```ts fragment
const engine = bw.agentEngine();
// Create a task with an explicit plan (no model needed), or pass { model: bw.ai }
// to let the planner decompose the goal.
const task = await engine.create('Find the pricing page and summarise the plans.', {
  steps: [
    { tool: 'web_search', args: { query: 'bashirweb pricing' } },
    { tool: 'web_extract', args: { url: 'https://example.com/pricing' } },
  ],
});
const result = await engine.run(task.id, {
  onStep: (step) => console.log(step.tool, step.status),
});
console.log(result.status, result.cursor, engine.auditLog.length);
```

`run(taskId, options)` accepts:

| Option   | Type                                    | Description                                            |
| -------- | --------------------------------------- | ------------------------------------------------------ |
| `owner`  | `string \| null`                        | Owner for isolation (defaults to the current context). |
| `signal` | `AbortSignal`                           | Cancel the run.                                        |
| `onStep` | `(step, task) => void \| Promise<void>` | Progress callback after each step.                     |

`goal` and `steps` are passed to `engine.create(goal, { steps })`, not to `run`.

A task's state (`AgentTask`) carries `id`, `goal`, `status`, `steps`, `cursor` (the next step to
run), timestamps and any `error`. Tasks are persisted in a `TaskStore` under the data directory.

**Resume.** If a run fails or is interrupted, `engine.resume(taskId, options)` re-runs from the
persisted `cursor`, replaying completed steps' saved state and continuing. Resume works only from a
non-running, non-completed state.

**Audit.** `engine.auditLog` is a bounded list (capped at 1000 entries) of audit records — one per
step — capturing what was called, the outcome and any error. This makes agent runs auditable.

The planner is constrained to the registered tool names: a plan that invents a tool fails fast rather
than executing a wrong call. Model output is untrusted text and is never used to bypass the safety
layer. See [Security](security.md#untrusted-content).

## MCP server

```bash
bashirweb mcp            # JSON-RPC 2.0 over stdio
```

Client configuration (Claude Desktop, Cursor, VS Code and other MCP clients):

```json
{
  "mcpServers": {
    "bashirweb": { "command": "npx", "args": ["bashirweb", "mcp"] }
  }
}
```

Protocol versions `2025-06-18`, `2025-03-26` and `2024-11-05` are supported. Methods: `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`, `notifications/initialized` and `notifications/cancelled` (which aborts an in-flight call). Tool failures are returned as `isError: true` results with the structured error as JSON text. Screenshots are returned as MCP image content.

### Resources and prompts

Beyond tools, the MCP server exposes **resources** (read-only data by URI) and **prompts** (reusable message templates). Built-in resources:

- `bashirweb://version` — version and runtime mode (`text/markdown`)
- `bashirweb://health` — health status and runtime checks (`text/markdown`)
- `bashirweb://index/stats` — search index statistics (`application/json`)

Built-in prompts:

- `summarize` — takes `topic`, produces a summarisation request
- `compare` — takes `a` and `b`, produces a comparison request

Register custom ones programmatically with `ResourceRegistry` and `PromptRegistry`:

```ts nocheck
const resources = new ResourceRegistry().register({ uri: 'myapp://config', name: 'config', mimeType: 'application/json' }, () => ({
  uri: 'myapp://config',
  mimeType: 'application/json',
  text: JSON.stringify(myConfig),
}));
const prompts = new PromptRegistry().register({ name: 'review', description: 'Review a page' }, (args) => [
  { role: 'user', content: { type: 'text', text: `Review ${args.page}` } },
]);
const mcp = new McpServer(registry, { resources, prompts });
```

### Auth

Set `mcp.authToken` (or `BASHIRWEB_MCP_AUTH_TOKEN`) to require a token. When set, `tools/call`, `resources/read` and `prompts/get` reject requests that don't pass `params.authToken` matching the token. `initialize`, `ping` and the list methods (`tools/list`, `resources/list`, `prompts/list`) are not gated, as they reveal only metadata. When the token is omitted, all methods are permitted (the default).

Programmatic use: `await bw.mcp().serve()`, or `new McpServer(registry, { resources, prompts, authToken }).serve(input, output)` with any streams.

Content returned by the tools comes from arbitrary web pages and is **untrusted**. MCP clients should treat it as data. `detectPromptInjection(text)` from `bashirweb` flags common injection phrasing if you post-process content yourself, and `wrapUntrusted(text, source)` adds a delimiter and notice.

## Optional local models

AI is **disabled by default**, and nothing in BashirWeb requires it. Core packages contain no AI SDKs; ESLint enforces this. If you run a local model, BashirWeb can call it over plain HTTP:

```ts
// bashirweb.config.ts
import { defineConfig } from 'bashirweb';

export default defineConfig({
  ai: { enabled: true, provider: 'ollama', model: 'llama3.2' }, // endpoint defaults to http://127.0.0.1:11434
});
```

`provider: 'openai-compatible'` works with llama.cpp server, vLLM, LM Studio and similar servers. It requires `endpoint`, and a bearer token is read only from the `BASHIRWEB_AI_API_KEY` environment variable.

```ts fragment
const health = await bw.ai.health(); // reachable? model available?
const summary = await bw.ai.summarize(doc.text, { maxWords: 120 });
const answer = await bw.ai.complete('Classify this page: ...', { temperature: 0 });

// Optional: plug a multimodal model into the visual inspector
page.visual.vision = bw.ai.asVisionAdapter();
const { description } = await page.visual.analyze('What does this page show?');
```

Model output is untrusted text. BashirWeb never feeds it back into browser actions automatically. `bw.ai` throws `ConfigurationError` when AI is disabled.
