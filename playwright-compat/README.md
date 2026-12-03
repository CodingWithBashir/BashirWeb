# playwright-compat

This directory tracks how BashirWeb lines up with the official Playwright API, member by member.

- `api-map.json` classifies every public class, method and event of the bundled playwright-core version. Each row
  holds a status, the BashirWeb equivalent, whether it is available remotely, its limitations and the test that
  verifies it. The statuses are defined in [AUDIT_REPORT.md](../AUDIT_REPORT.md).
- `audit.mjs` parses `playwright-core/types/types.d.ts` (via `scripts/playwright-api-surface.mjs`) and checks the map.
  It fails when:
  - a member is unclassified;
  - the map names something Playwright does not have;
  - a verified row has no test evidence;
  - the installed Playwright version differs from the audited one;
  - the generated matrix in `AUDIT_REPORT.md` is out of date.

```bash
pnpm run compat                          # check (runs in CI)
node playwright-compat/audit.mjs --write # regenerate the matrix in AUDIT_REPORT.md
```

A row may be marked `V` (IMPLEMENTED_AND_VERIFIED) only when an integration test exercises the behaviour. A method
with a similar name does not count. Those tests run on Chromium, Firefox and WebKit in the CI engines matrix.

Behavioural scenarios that run the same steps through raw Playwright and through the BashirWeb local, remote and
agent APIs will be added here as Phase 1 lands.
