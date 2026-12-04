# Testing

BashirWeb ships its own test framework in the `@bashirweb/testing` package, wired to the `bw test` CLI command. It follows Playwright's model — tests, fixtures, `expect` web matchers, hooks and reporters — while running on BashirWeb's real browser stack, so every navigation goes through the policy layer.

## Running tests

```bash
bashirweb test                          # discover and run tests/
bashirweb test tests/auth.test.ts      # run specific files
bashirweb test --grep "login"          # filter by title
bashirweb test --tags smoke            # filter by tag
bashirweb test --list                  # show discovered tests without running
```

Tests are discovered from the `test` section of [the config](configuration.md#test). The runner loads each file in the current process, resolves fixtures, runs hooks and tests, and writes reports to `test.outputDir`.

## Writing tests

Import `test` and `expect` from `@bashirweb/testing`:

```ts nocheck
import { test, expect } from '@bashirweb/testing';

test('math works', () => {
  expect(1 + 1).toBe(2);
});

test('page loads with the expected title', async ({ page }) => {
  await page.goto('https://example.com');
  await expect(page).toHaveTitle(/Example/);
});
```

### The test API

| API                                                | Description                                                 |
| -------------------------------------------------- | ----------------------------------------------------------- |
| `test(title, body)`                                | Register a test. The body receives fixtures and `TestInfo`. |
| `test(title, options, body)`                       | Options include `timeout`, `tag`, `use` and `retries`.      |
| `test.skip(title, body)`                           | Register a skipped test (also `test.skip()` inside a body). |
| `test.only(title, body)`                           | Run only the marked tests.                                  |
| `test.fixme(title, body)`                          | Expect the test to fail; a pass is reported as skipped.     |
| `test.fail(title, body)`                           | Expect the test to fail; a pass fails the run.              |
| `test.extend(fixtures)`                            | Derive a test API with additional fixtures.                 |
| `test.use(options)`                                | Override fixtures for the current suite.                    |
| `test.step(title, body)`                           | Record a named step with timing in `TestInfo.steps`.        |
| `test.info()`                                      | Access the current `TestInfo` inside a running test.        |
| `describe(title, body)`                            | Group tests into a suite with shared hooks and options.     |
| `beforeAll`, `afterAll`, `beforeEach`, `afterEach` | Suite hooks; receive the suite's fixtures.                  |

### Fixtures

A fixture is a function `(deps, use) => ...` that provides a value via `await use(value)`. Code after `await use(value)` runs as **teardown** when the fixture's scope ends. Fixtures are either **test-scoped** (created per test, torn down after it) or **worker-scoped** (created once per worker):

```ts nocheck
import { test, expect } from '@bashirweb/testing';

const api = test.extend({
  // worker-scoped: shared across tests in the worker
  db: [
    'worker',
    async (_deps, use) => {
      const connection = await openDatabase();
      await use(connection);
      await connection.close(); // teardown
    },
  ],
  // test-scoped: fresh for each test
  user: async ({ db }, use) => {
    const user = await db.createUser();
    await use(user);
    await user.delete();
  },
});

api.test('sign in', async ({ user }) => {
  expect(user.name).toBeDefined();
});
```

The framework provides built-in fixtures backed by the real browser stack:

| Fixture      | Scope  | Value                                                     |
| ------------ | ------ | --------------------------------------------------------- |
| `browser`    | worker | A launched `BashirBrowser` (engine from `test.browsers`). |
| `context`    | test   | A `BashirContext` (isolated cookies and storage).         |
| `page`       | test   | A `BashirPage`.                                           |
| `apiRequest` | test   | A policy-checked `ApiRequest` bound to the context.       |

Only the fixtures a test declares as parameters are resolved — a pure-logic test never launches a browser.

### `expect` web matchers

The framework re-exports `expect` with async web matchers for pages and locators, plus standard assertions:

```ts nocheck
await expect(page).toHaveTitle(/BashirWeb/);
await expect(page).toHaveURL('https://example.com/');
await expect(page.locator('h1')).toBeVisible();
await expect(page.locator('h1')).toContainText('Welcome');
```

Matchers poll until they pass or the `test.expectTimeout` elapses.

## Filtering

- `--grep <regex>` / `--grep-invert` — match test titles.
- `--tags a,b` — run tests tagged with any of the given tags (`test('x', { tag: 'smoke' }, ...)`).
- `--project <name>` — run a single configured project.

## Running the BashirWeb test suites

The project's own suites use the same runner plus Vitest projects. From the repo root:

```bash
pnpm test                 # unit + integration + e2e
pnpm test:unit            # unit only (no browser needed)
pnpm test:integration     # integration only (needs a browser)
pnpm test:package         # e2e / package install tests
pnpm exec vitest run tests/integration/<file>.test.ts   # a single file
pnpm exec vitest run --project integration -t "name"   # a single test by name
```

- **Unit tests** (`tests/unit/`) cover pure logic: config, security policy, search, extraction,
  workflow, trace parsing and the testing framework. No browser required.
- **Integration tests** (`tests/integration/`) exercise real browsers against a local fixture site
  (`tests/fixtures/site`, served on `127.0.0.1`). They cover browser, crawl, search, connect,
  workflows, the hosted server, MCP and the CLI.
- **E2E / package tests** (`tests/e2e/`) verify the built package installs and runs.

Integration tests need a browser engine. Install Chromium with
`bashirweb browser install chromium` (or `pnpm setup:chromium-fallback` in sandboxes). In CI,
Firefox and WebKit run via `BASHIRWEB_BROWSER`.

## Debugging tests

- **Run a single test:** use `-t "<name>"` or point Vitest at one file.
- **Verbose logs:** set `logging.level` to `debug` in config, or `BASHIRWEB_LOG_LEVEL=debug`.
- **Inspect a failing page:** in an integration test, capture a screenshot or `page.content()` in the
  `finally` block and assert on it, or use `page.inspect()` to list interactive elements.
- **Slow tests:** raise `test.timeout` for a specific test, or lower `crawler.perDomainDelay` in test
  config (the test helper already sets it to `0`).
- **A test is flaky:** prefer deterministic fixtures over timing-dependent assertions. Use
  `expect(...).toBeVisible()` (which polls) rather than fixed sleeps.

## Reporters

The `list` reporter prints one line per test as it runs; the `json` reporter writes a machine-readable summary to the output directory. Both report pass/fail/skip, durations, errors and `test.step()` timings.
