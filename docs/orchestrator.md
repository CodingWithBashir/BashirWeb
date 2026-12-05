# BashirWeb — Unified Multi-Agent Orchestrator (Phase 3)

Phase 3 transforms Agent 1 (browser operator) and Agent 2 (local computer agent) from two
independent implementations into **one coordinated, locally powered AI agent platform**.

## 1. Architecture

```
                    ┌─────────────────────────────────────────────┐
   Natural-language │         MultiAgentOrchestrator               │
   objective  ─────▶│  (packages/agent/src/orchestrator.ts)       │
                    │                                              │
                    │  1. Plan: local model decides which agent(s) │
                    │  2. Delegate: split into subtasks            │
                    │  3. Collect: gather subtask results          │
                    │  4. Verify: model checks completion          │
                    │  5. Synthesize: produce final report        │
                    └──────────┬───────────────────┬───────────────┘
                               │ delegate          │ delegate
                               ▼                   ▼
                    ┌──────────────────┐  ┌──────────────────────┐
                    │  Agent 1         │  │  Agent 2             │
                    │  BrowserOperator │  │  ComputerAgent      │
                    │  (browser_*)     │  │  (computer_*)       │
                    └──────────────────┘  └──────────────────────┘
                               ▲                   ▲
                               └────────┬──────────┘
                                        │ shared
                          ┌─────────────────────────────┐
                          │  LocalModelClient (Ollama) │
                          │  NO external AI APIs       │
                          └─────────────────────────────┘
```

Both agents and the orchestrator share **one local reasoning infrastructure**
(`LocalModelClient` → `LocalReasoningModel`). The model makes real decisions: objective
understanding, agent selection, planning, tool choice, observation interpretation, error
recovery, and completion verification.

## 2. Local AI reasoning — NO external APIs (mandatory)

BashirWeb uses **local models only** for AI reasoning. This is a non-negotiable architectural
requirement:

- **No** OpenAI, DeepSeek, Gemini, Anthropic, Groq, OpenRouter, or any hosted inference.
- **No** API-key configuration for cloud providers.
- **No** cloud fallback — if the local model server is unreachable, reasoning fails loudly.
- **No** hardcoded responses or fixed workflows — the model decides everything.

Supported local runtimes:

| Provider | Endpoint (default) | Notes |
|----------|-------------------|-------|
| `ollama` | `http://127.0.0.1:11434` | Install from [ollama.com](https://ollama.com), run `ollama pull llama3.1` |
| `openai-compatible` | user-specified | Works with llama.cpp server, vLLM, LM Studio |

### Setup

```json
// bashirweb.config.json
{
  "ai": {
    "enabled": true,
    "provider": "ollama",
    "model": "llama3.1"
  }
}
```

### Detection

```bash
bashirweb agent models
```

Detects the local server and lists installed models. If no local model is available,
the orchestrator **does not** silently fall back to cloud — it explains the setup needed.

### Programmatic

```ts
import { createLocalModel, createLocalReasoningModel, detectLocalModel } from 'bashirweb';

const client = createLocalModel(config.ai);           // null if ai disabled
const availability = await detectLocalModel(client);  // { available, detail, models }
const model = createLocalReasoningModel(client);      // throws ConfigurationError if null
```

`createLocalReasoningModel(null)` throws a `ConfigurationError` explaining that a local model
is required — it never fakes scripted reasoning or connects to a cloud API.

## 3. Shared task lifecycle

All tasks (orchestration and per-agent) share a unified lifecycle with these states:

```
created → planning → running → (waiting_for_agent | waiting_for_user | paused |
          recovering | verifying) → completed | failed | cancelled
```

| State | Meaning |
|-------|---------|
| `created` | Task recorded, not yet planned |
| `planning` | Orchestrator is asking the model to plan delegation |
| `running` | Subtasks are being delegated and executed |
| `waiting_for_agent` | A subtask is in progress with an agent |
| `waiting_for_user` | A blocker requires human intervention (paused safely) |
| `paused` | An agent paused (checkpoint saved) |
| `recovering` | Resuming from a verified checkpoint after intervention |
| `verifying` | Orchestrator is checking completion / synthesizing |
| `completed` | Objective achieved, report produced |
| `failed` | An error ended the task |
| `cancelled` | User or orchestrator stopped the task and its dependents |

The **original objective is never lost** during delegation — it is stored on the
`OrchestrationTask` and passed through to every subtask.

### Cancel / pause / resume / recovery

```ts
const task = await orch.run('Research docs and inspect project');
// task.status might be 'waiting_for_user' if a blocker arose
const resumed = await orch.resume(task.id);   // recovers from checkpoint
orch.stop(task.id);                          // cancels + stops all dependent agents
orch.stopAll();                              // cancels everything
```

## 4. Human intervention

A **single shared mechanism** handles all blockers: login walls, CAPTCHAs, protected-folder
access, file-modification approval, terminal authorization, and site unavailability.

When a blocker is hit:

1. The task state is saved (checkpoint persisted).
2. The orchestration/agent transitions to `waiting_for_user`.
3. The `intervention` field explains exactly what the user needs to do.
4. After the user resolves the blocker, `resume()` recovers from the verified checkpoint.

## 5. Security review (Agent 2's 11-level permission system)

The existing 11-level cumulative permission gate (`deny` → `root`) is hardened by the
`AuditedGate` (`packages/computer/src/security-review.ts`):

- **Default least-privilege**: default level is `observe` (read-only, no writes, no
  execution, no network).
- **Sensitive-file protection**: `.env`, SSH keys, `.aws/credentials`, `.git/config`,
  `.npmrc`, `.netrc`, tokens, cookies, certificates, and password stores are **always**
  blocked regardless of level — both for direct file access and for commands that reference
  them.
- **No auto-grant of privileged levels**: `execute-any`, `network`, `admin`, and `root`
  can **only** be reached via `requestEscalation({ level, reason, authorized: true })`.
  Direct `setLevel()` on a privileged level throws. There is no implicit, default, or
  delegated path to these levels.
- **Separation of capabilities**: listing/metadata, read, write, delete, terminal, network,
  and desktop remain distinct checks — they are not conflated.
- **Audit trail**: every check and escalation is recorded with a timestamp, action, level,
  and result.

### Trust boundary (browser → computer)

`TrustBoundaryGuard` ensures the **browser agent (Agent 1) cannot drive the computer agent
(Agent 2)** to execute instructions originating from an untrusted webpage. Browser-sourced
content (page text, extracted data, model reasoning about a page) is treated as untrusted
data. `assertSafeToDelegate()` rejects any computer-agent action whose context contains
instruction patterns (`sudo`, `rm -rf`, `curl | sh`, "you must run", etc.).

```ts
const report = securityReviewReport(gate);
// { level, capabilities, sensitiveProtection, privilegedLocked, auditCount, recommendations }
```

## 6. Desktop automation assessment

`packages/computer/src/desktop-assessment.ts` assesses what real Linux desktop control would
require — **without implementing it**. It inspects the environment before choosing a framework:

- Detects the display server: **X11**, **Wayland**, or **none** (headless).
- Checks for desktop-automation binaries: `xdotool`, `ydotool`, `wmctrl`, `scrot`, `import`, `grim`.
- Recommends an adapter strategy: `x11-xlib`, `x11-xdotool`, `wayland-ydotool`, or `none`.
- **Desktop control stays disabled** until permissions and implementation are verified.
  `createDesktopControlAdapter()` always throws in the current state — no fake/mock adapters.

```ts
const assessment = await assessDesktopAutomation();
// { displayServer, canControlDesktop, reason, availableBinaries, missingBinaries, ... }
```

In this sandbox the assessment reports `displayServer: 'none'` (headless) — desktop control is
not possible. The adapter interface (`DesktopControlAdapter`) is defined for future verified
implementations.

## 7. CLI

```bash
bashirweb agent run "<objective>"   # Run the orchestrator with a natural-language objective
bashirweb agent models              # Detect installed local models
bashirweb agent status              # Show task persistence location
```

`bashirweb agent run` checks for a local model first; if none is available, it exits with
code 2 and explains how to install Ollama. It never connects to a cloud AI API.

## 8. Tests (A–J)

`tests/integration/orchestrator.test.ts` covers:

| Test | Description |
|------|-------------|
| A | Agent 2 inspects a project (filesystem read within roots) |
| B | Agent 1 researches docs in multiple tabs |
| C | Orchestrator delegates to both agents and combines results |
| D | Agent 2 requests file-modify permission (observe vs workspace, privileged escalation) |
| E | Agent 1 requests intervention (CAPTCHA → waiting_for_user) |
| F | Pause and resume from checkpoint |
| G | One agent fails, orchestrator recovers and synthesizes |
| H | Cancellation stops dependent agents |
| I | Untrusted webpage cannot influence Agent 2 (sensitive files, trust boundary, privileged levels) |
| J | Real local inference coordinating a full task — **BLOCKED** when no local model (mocks don't count) |

## 9. Offline capabilities

Without a local model, all **non-AI** functionality remains fully usable: browser automation,
crawling, search, extraction, filesystem/terminal tools (at the configured permission level),
and the CLI. Only AI-driven orchestration and agent reasoning require a local model.

## 10. Limitations

- **No local model in sandbox**: TEST J (real-AI orchestration) is reported as blocked. The
  orchestrator and agent reasoning paths are tested with scripted models, but real model
  decisions require an installed local model (Ollama).
- **Desktop control disabled**: no display server in the sandbox; adapter implementation
  pending verification.
- **No cloud AI**: by design, there is no path to external inference — this is a constraint,
  not a gap.
- **Browser integration tests** require system libraries (`libnspr4`, `libnss3`) for the
  Chromium binary; these are not installed in the sandbox and `apt` is blocked. This is a
  pre-existing environmental limitation, not a code issue. All unit tests and the
  orchestrator/computer agent tests pass.
