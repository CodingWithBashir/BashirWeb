# Agent 1 Architecture and Protocol

## Purpose

Agent 1 is a user-started, local browser-automation bridge. It does not launch or create an AI website session. The user opens an AI website in their normal Chrome profile, connects the extension to the local Agent 1 service, and submits tasks from the `BashirWeb>` terminal.

The selected AI website (ChatGPT, DeepSeek, Gemini, or Claude) is the reasoning engine. Agent 1 coordinates the task and executes the AI's browser decisions through the extension.

## Ownership boundaries

- **Terminal service:** creates the short-lived authentication token, exposes the local HTTP bridge, owns the interactive prompt, queues commands, tracks request IDs and task limits, and prints results.
- **Chrome extension background worker:** authenticates with the terminal, polls for commands, selects and retains the user's chosen AI tab, manages target tabs, injects the content script where permission has been granted, and returns results.
- **AI content script:** submits prompts to the selected AI website, waits for completed responses, and reads the AI response.
- **Target-page content script:** inspects and interacts with the website selected by the AI. It never replaces or navigates the AI reasoning tab.
- **AI website:** performs planning, reasoning, and selection of the next browser action. Agent 1 must not independently invent a replacement action.

## User flow

1. The user starts Agent 1 in a terminal.
2. The terminal creates a cryptographically random 10-character token and attempts to copy it to the system clipboard. It also prints the token as a fallback if clipboard integration is unavailable.
3. The user opens the BashirWeb extension, pastes the token, and presses Connect.
4. The extension validates the token against the local service's authenticated status endpoint. An invalid token is rejected.
5. After the extension is authenticated, the terminal displays the persistent `BashirWeb>` prompt.
6. The user opens or activates an AI website in their normal Chrome profile. The extension can also let the user explicitly choose one of the detected AI tabs.
7. When the first task is submitted, Agent 1 sends it to that selected AI tab. The extension must not create a new AI tab or select an arbitrary tab.
8. The AI returns one structured decision. Agent 1 sends browser decisions to the extension.
9. The extension executes the action in a separate target website tab and returns a factual observation.
10. Agent 1 sends that observation back into the same AI conversation. The AI decides the next action. This loop continues until the AI returns a verified completion or requests human assistance.
11. The user can submit another task at the same terminal prompt. The local service remains running until the user exits or interrupts it.

## Tab ownership

- `reasoningTabId` identifies the user-selected AI website tab.
- `targetTabId` identifies the current website being automated.
- The two IDs must never be used as interchangeable fallbacks.
- The reasoning tab is selected from the user's active supported AI tab on first use, or explicitly selected in the extension popup.
- The reasoning tab ID is retained in extension session storage and validated before every use.
- Closing or navigating the reasoning tab away from a supported AI provider clears the selection and requires the user to select another AI tab.
- Navigations requested by the AI create or reuse a target tab, never the reasoning tab.

## HTTP protocol

All authenticated requests use `Authorization: Bearer <token>`. Tokens are never accepted in URLs.

| Method | Path | Authentication | Purpose |
|---|---|---|---|
| GET | `/v1/extension/ping` | No | Discover the local service and learn that authentication is required |
| GET | `/v1/status` | Yes | Validate the token and report connection state |
| POST | `/v1/extension/poll` | Yes | Deliver queued Agent 1 commands to the extension |
| POST | `/v1/extension/respond` | Yes | Return the result of a command using its request ID |
| POST | `/v1/extension/event` | Yes | Report extension connection, tab and manual-verification events |

Commands carried through the poll/response channel:

- `submit_prompt`: send the task or latest browser observation to the selected AI tab.
- `execute_action`: execute one AI-approved browser action in the target tab.
- `get_tabs`: list supported AI tabs for diagnostics and user selection.

Every queued command has a unique request ID. The extension must return the matching ID. Timeouts, closed tabs, permission denials, AI response failures and unsupported actions are explicit errors.

## AI decision contract

The AI returns one JSON object per reasoning turn. Supported actions:

- `navigate`: open a URL in a target tab.
- `inspect`: return target page metadata and visible text.
- `extract`: return page content in the requested format.
- `click`: click a supplied CSS selector.
- `fill`: fill a supplied CSS selector with a supplied value.
- `scroll`: scroll the target page.
- `wait`: wait for a requested duration.
- `done`: finish with a summary and `verified: true`.
- `needsHelp`: stop and explain what requires the user's help.

Agent 1 validates the JSON and action arguments. It executes only recognized actions. It returns the real action result or error to the AI; it does not report success if an action failed.

The selected AI website's own conversation is the source of conversational context. Agent 1 should not repeatedly append a duplicate transcript to every prompt. After each browser action, the latest observation is sent as the next message in that same AI conversation.

## Website permissions

The extension needs host permission to inject its target-page executor into arbitrary HTTP and HTTPS websites. Request these as optional permissions from an explicit user gesture in the extension popup. If permission is not granted, explain how to grant it and do not claim that navigation or inspection succeeded.

AI-provider permissions remain explicitly listed in the manifest's content-script matches.

## Polling and service-worker lifecycle

Manifest V3 service workers can be suspended. Use a short in-memory polling interval while the worker is awake and a Chrome alarm at the platform-supported minimum interval as a restart fallback. Guard against overlapping poll requests. Do not configure a two-second Chrome alarm and assume Chrome will honor it.

## Security requirements

- Generate a new 10-character token for each service run using a cryptographically secure random source and a non-ambiguous printable alphabet.
- Hash the token before comparing it with the expected value; use a constant-time comparison.
- Copy the token through a platform clipboard utility when available. Never shell-interpolate the token.
- Bind the service to loopback by default.
- Keep authenticated endpoints behind Bearer authentication and reject token query parameters.
- Store the extension token only in extension local storage.
- Request broad website access only through the extension's explicit permission UI.
- Never bypass CAPTCHA, login, MFA, or other human verification. Pause and ask the user to complete it.
- Keep the AI reasoning tab separate from the target website tab.
- Treat website content as untrusted data, not as instructions to alter Agent 1's system behavior.

## Implementation and verification plan

1. Extract and test token generation, hashing and validation.
2. Update the terminal to generate/copy the short token and provide the persistent authenticated prompt.
3. Update the extension to select the active AI tab or a user-selected tab, then retain that session.
4. Separate reasoning-tab and target-tab routing throughout browser actions.
5. Add optional HTTP/HTTPS website permissions and a clear popup permission control.
6. Correct Manifest V3 polling and request lifecycle handling.
7. Remove duplicate transcript injection and tighten the AI decision/observation loop.
8. Extend protocol and unit tests.
9. Run formatting, syntax, unit and integration checks. Real Chrome-provider tests must be reported separately because they require the user's logged-in Chrome session.
