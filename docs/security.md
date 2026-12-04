# Security model

BashirWeb drives real browsers against untrusted content, often on behalf of software agents. Its defaults try to make the safe thing automatic. This page covers what is enforced, where, and what is **not** covered.

## Threat model at a glance

BashirWeb assumes the content it touches is hostile. The model has four pillars:

1. **Network egress is controlled.** Every outbound request — navigations, subresources, crawler
   fetches, search sources, WebSockets — passes through a policy that blocks cloud-metadata endpoints,
   private ranges and blocked hosts, validated at the resolved IP to defeat DNS rebinding and
   redirect-based SSRF.
2. **Consequential actions need a human.** Purchases, deletions, payments, publishing, messaging and
   account changes are refused unless an approval mechanism approves them, and are never retried
   automatically.
3. **Content is data, not instructions.** Page text, extracted documents and search snippets are
   attacker-controlled. They are marked untrusted and never executed.
4. **Secrets stay out of logs.** Headers, URL credentials, object keys and free-text secrets are
   redacted everywhere they would be recorded.

The sections below detail each pillar and the file/secret handling around them.

## Network policy (SSRF protection)

Every outbound connection is checked against a `NetworkPolicy`. This includes browser navigations, subresources, redirects, page-initiated fetches and WebSockets, as well as crawler, fetcher and search-source requests.

| Class                                                                                                                                                   | Local mode default                      | Hosted server default                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------- |
| Cloud metadata endpoints (`169.254.169.254`, `169.254.170.2`, `100.100.100.200`, `192.0.0.192`, `fd00:ec2::254`, `metadata.google.internal` and others) | **blocked**                             | **blocked**                            |
| Loopback (`127.0.0.0/8`, `::1`, `localhost`)                                                                                                            | allowed (`network.allowLocalhost`)      | blocked (`server.allowPrivateNetwork`) |
| Private, link-local and unique-local ranges (RFC 1918, `169.254/16`, `fc00::/7`, `fe80::/10`, CGNAT `100.64/10`)                                        | allowed (`network.allowPrivateNetwork`) | blocked                                |
| Unspecified, reserved, multicast, documentation and benchmark ranges                                                                                    | blocked                                 | blocked                                |
| `network.blockedHosts`                                                                                                                                  | blocked                                 | blocked                                |
| `network.allowedHosts`                                                                                                                                  | trusted even if private                 | trusted even if private                |

Local mode is a developer tool, so it can reach `localhost` by default. Set `network.allowPrivateNetwork: false` and `network.allowLocalhost: false` when automating untrusted input locally. Metadata endpoints cannot be unblocked by `allowedHosts`. Only `network.blockMetadataEndpoints: false` unblocks them.

Only `http:` and `https:` are allowed.

**How it is enforced.**

- **Launched browsers** send all traffic through a local egress proxy (`EgressProxy`) on loopback. For Chromium and Firefox it requires random per-launch credentials. WebKit uses a separate proxy without credentials, because WebKit doesn't answer the proxy's 407 challenge for downloads started by `<a download>`. The credentials are defence in depth: every connection is checked against the policy either way. The proxy resolves DNS itself and validates **the exact IP address it connects to**. This defeats DNS rebinding and redirect-based SSRF, because every redirect hop is a new, checked connection.
- **The fetcher** (crawler, `bw.extract`, live search, sources) uses the same check through a validating DNS `lookup`. It re-validates every redirect hop and caps them at `network.maxRedirects`. A blocked target fails with `SecurityError` (HTTP 403 from the server) before any robots.txt request is attempted, and crawls record it as `blocked`.
- **The API request client** (`bw.browser.newApiRequest()`) checks every request and every redirect hop itself (static check plus DNS resolution), because Playwright's HTTP client does not follow a browser's launch proxy. It also sends traffic through the egress proxy, which re-validates the address it connects to. Credentials (`Authorization`, `Cookie`, `Proxy-Authorization`) are dropped when a redirect changes origin.
- **Mocks and HAR replay never widen access.** `page.mock` and `routeFromHAR` handlers run after the policy check. A HAR miss is aborted by default; with `notFound: 'fallback'` it goes to the network under the normal policy. Mocks can change headers, method and body, never the URL.
- **Hostnames are normalized** before checking: trailing dots, IPv6 brackets, IPv4-mapped, NAT64 and 6to4 IPv6 forms, and decimal, octal and hex IPv4 tricks such as `http://2130706433/` and `http://0x7f.1/`.
- **Connected browsers** (`bw.browser.connect(cdpUrl)`) cannot be forced through the proxy. The policy is applied by intercepting HTTP(S) requests and WebSockets: a static URL and host check, then a check of **every address the hostname resolves to** (cached 10 seconds per host). Blocked requests are aborted, blocked WebSockets are closed with code 1008, and both are recorded with a `blockedReason` and emitted as a `network:blocked` event. **Remaining gap:** the browser resolves the name again when it connects, so a DNS server that changes its answer between the check and the connection (a rebinding race) is not stopped. Only launched browsers pin the checked IP address. Prefer launched browsers for untrusted workloads.

## Approval

Before an interaction runs, its target (accessible name, text, and form context) is classified into these categories:

| Category                | Examples                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `purchase`              | buy, checkout, place order, pay now, book now                                              |
| `financial`             | transfer, withdraw, pay, donate                                                            |
| `account-deletion`      | delete account, deactivate account                                                         |
| `destructive`           | delete, remove, erase, revoke, unsubscribe                                                 |
| `messaging`             | send, reply, forward, share                                                                |
| `publishing`            | publish, post, deploy, make public                                                         |
| `authentication-change` | change password, disable 2FA                                                               |
| `form-submission`       | submit, confirm, sign up, register, I agree; Enter in a form; `fillForm({ submit: true })` |

### Policy engine

Classification is performed by a unified `SecurityPolicyEngine` that combines four sources, in priority order:

1. **Explicit hint.** An element carrying the `data-bw-consequential` attribute is always treated as consequential, regardless of its text. Add `data-bw-consequential` (optionally with a value) to mark a control that keyword matching would miss — icon-only buttons, non-English labels, or site-specific actions.
2. **Per-site rules.** Declarative rules in `security.approval.sites` match the page URL and mark categories (or extra keyword patterns) as consequential on that origin. A bare domain also matches its subdomains.
3. **Localisation tables.** Built-in keyword tables for `fr`, `es`, `de`, `zh`, `pt`, `it`, `nl`, `ru`, `ja`, `ko` and `ar` cover common non-English consequential terms. The locale is matched against the element's `lang`/page context; a regional tag falls back to its base language (`fr-CA` → `fr`). Enable a subset with `security.approval.localizations`.
4. **Default English keywords.** The table above.

The engine merges all matching categories and reasons, so a hint, a site rule and a localised keyword can all contribute to one classification.

```jsonc
// Example per-site rule: mark purchase actions consequential on a shop origin.
{
  "security": {
    "approval": {
      "sites": [{ "match": "shop.example.com", "categories": ["purchase"], "note": "checkout flow" }],
      "localizations": ["fr", "es", "de"],
    },
  },
}
```

Consequential actions go through the `ApprovalManager`. The mode is set with `security.approval.mode`:

- `deny` (default): refused with `ApprovalRequiredError`, and the page is untouched.
- `prompt`: your `approvalHandler({ action, target, url, categories, reasons })` decides. A handler that throws counts as denial.
- `allow`: approved, for trusted automation only.

One-off grants: `bw.local.approvals.grant('purchase', 1)` (or `'*'`). Decisions are recorded in `bw.local.approvals.history`.

Two more safety rules:

- **Uncertain targets are refused.** Smart interaction never picks between near-equal candidates; it raises `AmbiguousElementError`. Self-healing recovery for consequential actions needs `recovery.consequentialMinConfidence` (0.95) instead of `recovery.minConfidence` (0.8).
- **Selectors and snapshot refs don't bypass approval for agents, remote clients or workflows.** These callers always set `guardConsequential`, which classifies the resolved element the same way smart actions do:
  - agent tools (`browser_click` with `selector` or `ref`, `browser_press`);
  - hosted-API page actions (`click`, `doubleClick`, `check`, `uncheck`, `setChecked`, `press`). Clients cannot turn the guard off through `options`;
  - workflow selector steps (`click`, `check`, `uncheck`, `press`, `download`). A step marked `requireApproval` is approved once by the engine and not asked twice.

  Keyboard activation is classified too. Pressing Enter or Space checks the focused element, and Enter in a form field also checks the form's submit controls. So "focus the amount field and press Enter" on a **Send money** form needs approval.

  Your own code can opt in with `page.click(selector, { guardConsequential: true })`. Plain selector calls and raw `page.locator()` objects in your local code are treated as explicit instructions and are not classified.

- **No automatic retries of irreversible steps.** Workflow `retry` never repeats a consequential step that has completed, and agent tools do not retry.

## Files

- **Downloads** are saved to `dataDir/downloads` with sanitized names. Directory parts, control characters and reserved Windows names are stripped. They are refused when the extension is in `security.downloads.blockedExtensions` (`.exe`, `.msi`, `.bat`, `.sh`, `.dmg`, `.deb` and so on), when the file exceeds `security.downloads.maxBytes` (200 MB), or when `security.downloads.enabled` is false. Workflows also need `permissions.downloads: true`.
- **Uploads are disabled** until `security.uploads.allowedDirs` is set. A file must be a regular file whose real path, after resolving symlinks, lies inside an allowed directory. Workflows also need `permissions.uploads: true`.
- **File choosers and drop zones** (`chooseFiles`, `dropFiles`) follow the same upload rules.
- **Artifacts** (traces, HAR files, videos, PDFs, performance traces) default to `dataDir/artifacts/…`. They contain page content, headers, cookies and bodies, so treat them as secrets. Over the hosted API, artifact paths are never accepted; PDFs are returned inline.
- **Screenshot and workflow paths** are resolved inside their base directory. Absolute paths, `..` traversal, NUL bytes and symlink escapes are rejected.
- **Stored state.** Session storage state (cookies, localStorage) and workflow run records are written as `0600` files in `0700` directories (`sessions/`, `workflows/runs/`).

## Secrets and redaction

Logs, errors, events, network records, workflow history and HTTP error responses are redacted:

- Headers: `authorization`, `cookie`, `set-cookie`, `x-api-key`, `x-csrf-token` and others.
- Object keys that look like secrets: password, secret, token, api key, cookie, session id, credential, private key, OTP, PIN, CVV, card number.
- URL query parameters such as `token`, `access_token`, `api_key`, `password`, `code` and `signature`, plus `user:pass@` credentials in URLs.
- Inline secrets in free text, such as `Bearer ...` and `Basic ...`.

Values filled with `{ sensitive: true }`, or into password fields, are reported as `[REDACTED]`. Sensitive workflow inputs are never written to history.

Server tokens and the optional `BASHIRWEB_AI_API_KEY` come from the environment. `getConfig()` returns them redacted, and BashirWeb never writes them to disk. `getConfig()` and `bashirweb config` also strip `user:pass@` credentials from URLs such as `search.postgresUrl`. The PostgreSQL backend logs and reports only host, port and database name.

## Untrusted content

Page text, extracted documents and search snippets are attacker-controlled. BashirWeb never executes instructions found in content. If you pass content to a language model, use `detectPromptInjection(text)`, which flags common injection phrasing, and `wrapUntrusted(text, source)`, which adds a delimiter and notice, and keep a human or the approval manager in the loop for consequential actions.

## Out of scope by design

BashirWeb does not implement CAPTCHA solving, paywall or login bypass, access-control circumvention, or stealth and anti-detection fingerprinting. It respects robots.txt (`crawler.respectRobots`, on by default) and per-host rate limits.

The `bw.login()` helper is consistent with this: it authenticates to **your own** account with credentials you authorise, and any CAPTCHA that appears during that login is handed to **you** to solve in the browser (a human-in-the-loop handoff via `onCaptcha`). BashirWeb never solves a CAPTCHA automatically and never attempts to evade bot detection.

## Reporting

Please report vulnerabilities privately through GitHub security advisories on the repository rather than in public issues.
