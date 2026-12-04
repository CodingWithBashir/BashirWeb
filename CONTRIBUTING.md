# Contributing to BashirWeb

Thanks for contributing. This guide covers the development setup, the daily workflow, the conventions
to follow, and the checks every change must pass. BashirWeb is a pnpm monorepo of TypeScript packages;
the practices here keep the codebase consistent and the public API stable.

## Development setup

Prerequisites: **Node.js 22.16+ (22.x) or 24+** and **pnpm** (via `corepack enable`).

```bash
git clone https://github.com/CodingWithBashir/BashirWeb.git
cd BashirWeb
corepack enable
pnpm install
pnpm build
node packages/bashirweb/dist/cli/main.js browser install chromium
node packages/bashirweb/dist/cli/main.js doctor
```

In sandboxes without a system Chromium, `pnpm setup:chromium-fallback` installs a portable build under
`.cache/chromium/` that the test suite picks up automatically.

## Repository layout

```
packages/
  core/        Errors, config schema, events, redaction, utilities
  security/    Network policy, SSRF/DNS-rebinding, approval gates, prompt-injection detection
  browser/     Playwright adapter, BashirPage/BashirBrowser/BashirContext, smart + visual inspection
  search/      Crawler, search index (SQLite FTS5 / PostgreSQL), query service
  extraction/  HTML → text/markdown/structured extraction
  workflow/    Workflow engine and step types
  agent/       Agent engine, MCP server, agent tools
  server/      Hosted HTTP API, WebSocket streaming, dashboard backend
  bashirweb/   The BashirWeb facade, CLI, and package assembly
  testing/     The built-in test framework (test(), fixtures, reporters)
apps/dashboard  Vue 3 dashboard
tests/           unit, integration and e2e suites
docs/            documentation
playwright-compat/  Playwright compatibility inventory
```

## Daily workflow

1. **Branch** from the current work branch. Do not push to or rename the session branch.
2. **Make changes** in focused commits with version-style messages, e.g.
   `feat(search): incremental crawl change detection (v0.11)`.
3. **Run the checks** before committing:

```bash
pnpm typecheck     # TypeScript across all packages + the dashboard
pnpm lint          # ESLint
pnpm format:check  # Prettier
pnpm run docs      # Docs coverage + typecheck of every code block (needs pnpm build first)
pnpm test          # unit + integration + e2e
```

4. **Run the relevant suite** for a faster loop while iterating:

```bash
pnpm test:unit            # unit tests (no browser)
pnpm test:integration     # integration tests (need a browser)
pnpm exec vitest run tests/integration/<file>.test.ts   # a single file
```

5. **Push** to your branch and open a pull request.

## Commit messages

Use **version-style** messages, not phase labels:

```
feat(browser): credential-based login with human-in-the-loop CAPTCHA (v0.10)
fix(security): agent tools mark page content untrusted (v0.7)
docs: synchronize AUDIT_REPORT and DEVELOPMENT_STATUS (v0.8)
refactor(search): crawl pump loop avoid async promise executor (v0.9)
style: apply Prettier formatting across repo (v0.9)
```

Convention: `type(scope): description (vX.Y)`. Types: `feat`, `fix`, `docs`, `refactor`, `style`,
`test`, `chore`. Bump the version suffix to match the change magnitude.

## Conventions

- **Preserve the public API.** `packages/bashirweb` re-exports the other packages; changes to exported
  signatures are breaking. Add new capabilities additively.
- **No mocking real implementations.** Tests should exercise real code paths. Use the fixture engine
  and real browsers for integration tests.
- **Keep changes modular and production-oriented.** Put new browser capabilities in `@bashirweb/browser`,
  search in `@bashirweb/search`, etc. — not in the facade.
- **Never remove a working feature to make a test pass.** If a test is wrong, fix the test; if a
  feature is wrong, fix the feature.
- **Safety is non-negotiable.** BashirWeb does not bypass CAPTCHAs, paywalls, logins or other access
  controls, and ships no stealth or anti-detection features. Crawling respects `robots.txt` and rate
  limits by default. Consequential actions require an approval mechanism and are never auto-retried.
  Model output is treated as untrusted text. Do not add bypass or circumvention of any kind.

## Testing

- **Unit tests** (`tests/unit/`) cover pure logic: config, security policy, search, extraction,
  workflow, trace parsing, testing framework. No browser required.
- **Integration tests** (`tests/integration/`) cover real browser flows, the server, MCP, workflows,
  crawling and the agent. They need a browser engine (Chromium by default; Firefox/WebKit in CI).
- **E2E / package tests** (`tests/e2e/`) verify the built package installs and runs.

When you add a feature, add a regression test. When you fix a bug, add a test that fails without the
fix and passes with it. See [Testing](docs/testing.md) for the test framework.

Run a single test with a name filter:

```bash
pnpm exec vitest run tests/integration/login.test.ts
pnpm exec vitest run --project integration -t "hands a CAPTCHA"
```

## Documentation

Documentation is checked by `pnpm run docs` (`scripts/check-docs.mjs`). It enforces:

- **Coverage** — every config key, environment variable, CLI command, agent tool, HTTP route, page
  action and workflow step type is documented in its designated file.
- **Code blocks** — every `ts` block in `README.md` and `docs/` typechecks against the sources.
  Use a ` ```ts fragment ` fence for snippets that reference the common `bw`/`page` prelude
  variables; full ` ```ts ` blocks must be self-contained with real imports.
- **Links** — every `docs/*.md` is linked from `README.md`, and internal links resolve.

After changing the CLI, config, tools, routes or page actions, update the relevant doc so `pnpm run docs`
stays green. See [Configuration](docs/configuration.md), [CLI](docs/cli.md), [Agents](docs/agents.md),
[Server](docs/server.md) and [Workflows](docs/workflows.md).

## Playwright compatibility

The `playwright-compat/` directory holds a mechanical inventory of every Playwright 1.65.2 member and
its BashirWeb status. Regenerate it with:

```bash
pnpm run compat
```

When you add or change a browser capability, update `playwright-compat/api-map.json` and re-run
`pnpm run compat` so the inventory reflects reality. Do not pad the percentage by claiming
unimplemented APIs as implemented.

## Pull requests

- Keep PRs focused; one concern per PR where possible.
- Ensure `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm run docs` and `pnpm test` all pass.
- Describe what changed and why, and reference any related issues.
- Do not mark work complete while important tests are failing or unverified.

## Releasing

Releases are tracked in [CHANGELOG.md](CHANGELOG.md). Update it with the changes for the release,
bump the version in the relevant `package.json` files, and tag the release. The CI workflow
(`.github/workflows/ci.yml`) runs the full matrix (Linux/Windows/macOS package verification, browser
engine tests, Docker smoke tests) on `main` and pull requests.
