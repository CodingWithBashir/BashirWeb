# playwright-compat

This directory tracks how BashirWeb lines up with the official Playwright API, member by member. It is the source of truth for the claim "BashirWeb covers Playwright" — every public Playwright class, method and event is classified, mapped to its BashirWeb equivalent (or explicitly marked as not implemented), and verified by a test where possible.

The goal is to make the compatibility story **auditable and mechanically checked**, rather than a vague claim. If you want to know whether BashirWeb supports a specific Playwright feature, look it up here; if you want to add support, this directory tells you exactly what row to update and which test to write.

## What's in here

- **`api-map.json`** — the compatibility map. It classifies every public class, method and event of the bundled `playwright-core` version. Each row holds:
  - **`status`** — the classification (see below).
  - **`equivalent`** — the BashirWeb API that provides the same behaviour.
  - **`remote`** — whether it is available through the hosted/remote SDK.
  - **`limitations`** — any caveats or partial behaviour.
  - **`test`** — the test that verifies the row (required for verified rows).

  The statuses are defined in [AUDIT_REPORT.md](../AUDIT_REPORT.md).

- **`audit.mjs`** — the checker. It parses `playwright-core/types/types.d.ts` (via `scripts/playwright-api-surface.mjs`) and validates the map against the real Playwright surface. It is the guardrail that keeps the map honest.

## Statuses

Each row in `api-map.json` carries one of the statuses defined in `AUDIT_REPORT.md`. The full reference:

- **`V` — `IMPLEMENTED_AND_VERIFIED`** — BashirWeb implements the behaviour **and** an integration test exercises it. This is the only status that counts as a real, defensible claim of support.
- **`I` — `IMPLEMENTED_BUT_UNTESTED`** — BashirWeb implements the behaviour, but no test currently verifies it. Supported in principle, not yet verified. Treat with caution until a test is added.
- **`P` — `IMPLEMENTED_BUT_INCOMPLETE`** — BashirWeb implements the behaviour partially; some inputs or edge cases are not covered. The `limitations` field documents what is missing.
- **`S` — `PARTIALLY_IMPLEMENTED`** — Only part of the member's behaviour is available; the rest is a gap. Use the `equivalent` and `limitations` fields to see exactly what works.
- **`M` — `MISSING`** — BashirWeb does not implement this member. There is no equivalent.
- **`U` — `UNSUPPORTED_BY_DESIGN`** — The member is intentionally not supported (for example, a low-level escape hatch that would bypass BashirWeb's safety layers).
- **`N` — `NOT_APPLICABLE`** — The member does not apply to BashirWeb's model (for example, a Playwright-internal API with no external equivalent).

The two that matter most in practice are **`V`** and **`I`**: `V` is a verified claim, `I` is an unverified one. When you depend on a member, prefer a `V` row; if it is `I`, consider writing the test that promotes it to `V`.

A method with a **similar name** does not count as implemented — the behaviour must match. A `V` row is verified across Chromium, Firefox and WebKit in the CI engines matrix (CDP attach being Chromium-only), so a verified claim holds on all three engines.

> **A row may be marked `V` only when an integration test exercises the behaviour.** A method with a similar name does not count.

## The audit

`audit.mjs` parses the bundled Playwright type definitions and checks the map. It **fails** when any of these are true:

- a member is **unclassified** (Playwright has it, the map does not);
- the map **names something Playwright does not have** (the map is ahead of reality);
- a **verified row has no test evidence** (a `V` row with no test);
- the **installed Playwright version differs** from the audited one (the map is stale relative to the lockfile);
- the **generated matrix in `AUDIT_REPORT.md` is out of date** (the prose report and the machine map disagree).

This means the map can never silently drift from the real Playwright API or from the test suite.

## Commands

```bash
pnpm run compat                          # check (runs in CI)
node playwright-compat/audit.mjs --write # regenerate the matrix in AUDIT_REPORT.md
```

- **`pnpm run compat`** runs the check without writing. It is part of CI, so a stale or dishonest map fails the build.
- **`audit.mjs --write`** regenerates the human-readable matrix in `AUDIT_REPORT.md` from `api-map.json` after you have edited the map. Run this after changing the map so the prose report stays in sync.

## How to read a row

Each row maps a Playwright member to its BashirWeb story. For example, a Playwright locator method maps to:

- **`equivalent`**: the BashirWeb method or pattern that provides the same capability (often through the `by.*` builder or `page.smart.*`).
- **`remote`**: `true` if the remote SDK exposes it; `false` if it is local-runtime-only (for example, low-level browser internals).
- **`limitations`**: anything that differs — a narrower input set, a missing edge case, or a behavioural difference.
- **`test`**: the integration test file and case that verifies it. If this is empty, the row cannot be `V`.

Reading the `limitations` column is especially important: a `V` row means the _tested_ behaviour works, but the limitations field tells you where the implementation stops. A row can be `V` and still have limitations — "verified" means the tested path works, not that every possible input is covered.

**A concrete example.** Imagine a Playwright method like `page.click(selector)`. Its row would read roughly as:

- **`equivalent`**: `page.smart.click(description)` for human-described targets, or `page.click(selector)` for raw selectors — both routed through the policy-checked interaction layer.
- **`remote`**: `true` (clicks are available through the remote SDK).
- **`limitations`**: the smart variant ranks candidates and refuses to guess under ambiguity (raising `AmbiguousElementError`), which is _stricter_ than raw Playwright; consequential clicks are held behind the approval gate.
- **`test`**: `tests/integration/browser.test.ts` — "clicks, fills, selects and checks with CSS selectors" (and the smart-interaction cases).

This row tells you three things at once: what BashirWeb provides, whether it works remotely, and exactly where its behaviour deliberately diverges from Playwright for safety. The divergence is intentional, not a gap.

## CI integration

`pnpm run compat` runs in CI, so the map is checked on every push and pull request. This means a stale or dishonest map fails the build before it can ship:

- If you upgrade the bundled Playwright version, the audit detects the version mismatch and fails until you update `api-map.json` and regenerate the matrix with `--write`.
- If Playwright adds a new member, the audit fails (unclassified) until you add a row.
- If you claim a member is verified but remove or skip its test, the audit fails (verified row with no test evidence).
- If you edit `api-map.json` but forget to run `--write`, the prose matrix in `AUDIT_REPORT.md` drifts and the audit fails.

The practical upshot: the compatibility claim is enforced continuously, not asserted once. You can rely on the map being accurate for the version in the lockfile, and the build will tell you the moment it is not.

## How to add or update a row

1. Edit **`api-map.json`**: add or update the row for the Playwright member.
2. Set `status` to `I` initially (implemented, not yet verified).
3. Write an **integration test** that exercises the behaviour across the engines you claim.
4. Once the test passes in CI, set `status` to `V` and fill in the `test` field with the test's location.
5. Run `node playwright-compat/audit.mjs --write` to regenerate the matrix in `AUDIT_REPORT.md`.
6. Run `pnpm run compat` to confirm the map is consistent.

If you are adding support for a member that is not yet implemented at all, set the status accordingly and leave `equivalent` as `null` — the audit will track it as a gap until you fill it in.

## Why this matters

Playwright's API is large and evolving. Without a mechanical check, "we support Playwright" is an unverifiable claim that rots as Playwright ships new members or as BashirWeb's implementation drifts. The compat map makes the claim:

- **Specific** — one row per member, with an explicit equivalent.
- **Honest** — verified only when a test proves it.
- **Current** — checked against the installed Playwright version, so a version bump that changes the surface fails the build until the map is updated.

This is the same discipline applied to the rest of BashirWeb: deterministic, auditable, and failing loudly when reality and the map disagree.

## What BashirWeb will not do

BashirWeb's core library does not bypass CAPTCHAs, paywalls, logins or other access controls, and it ships no stealth or anti-detection features. **Note:** Agent 1 (Chrome Extension Bridge) can auto-attempt to solve CAPTCHAs (reCAPTCHA, hCaptcha, Turnstile, Cloudflare) as an interactive browser automation feature — this is an opt-in capability, not a core library bypass. Crawling respects robots.txt and rate limits by default. Consequential actions (purchases, deletions, payments, publishing, sending messages, account changes) are denied unless you configure an approval mechanism, and they are never retried automatically. Model output (when AI is enabled) is treated as untrusted text and never used to bypass these safeguards.

This is why some Playwright members are classified `UNSUPPORTED_BY_DESIGN`: low-level escape hatches that would let automation slip past BashirWeb's safety layers are intentionally left out, even where Playwright exposes them.

## Behavioural parity scenarios

Behavioural scenarios that run the same steps through **raw Playwright** and through the **BashirWeb local, remote and agent APIs** will be added here as the compatibility coverage lands. These scenario tests go beyond the per-member map: they run an identical interaction end-to-end through each API surface and assert the same outcome, proving that BashirWeb is not just API-compatible but _behaviourally_ compatible.
