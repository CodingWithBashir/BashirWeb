# Troubleshooting

This page collects the most common problems and how to resolve them, plus the diagnostic commands that
tell you what is actually going on. Start with [Diagnostics](#diagnostics) to get a clear picture of
your installation, then drill into the symptom below.

## Diagnostics

The first stop for any problem is `bashirweb doctor`:

```bash
bashirweb doctor
```

It checks the Node version, SQLite FTS5 availability, browser engines, the data directory and your
config sources, and prints a status for each. A healthy install reports `ok` for every check. Use
`--json` for machine-readable output:

```bash
bashirweb doctor --json
```

`bashirweb status` shows index, crawl-history and server status; `bashirweb config` prints the resolved
configuration (secrets redacted). Together with `doctor`, these three commands answer most "what is
wrong" questions.

Enable verbose logging to see what the runtime is doing:

```json
{ "logging": { "level": "debug" } }
```

or via the environment: `BASHIRWEB_LOG_LEVEL=debug`.

## Installation and environment

### `node:sqlite` / FTS5 is unavailable

BashirWeb's default index uses Node's built-in `node:sqlite` with FTS5. You need **Node.js 22.16+
on the 22.x line, or 24+**. Node 23.x does not bundle FTS5.

```bash
node -e "require('node:sqlite')"   # should print nothing / succeed
```

If this fails, upgrade Node. `bashirweb doctor` reports the exact reason. If you genuinely cannot use
`node:sqlite`, switch the index backend to PostgreSQL (see [Search](search.md#postgresql-backend)).

### Browser won't launch / "Executable doesn't exist"

Install a browser matching the bundled Playwright version:

```bash
bashirweb browser install chromium
# Linux, to also install system libraries:
bashirweb browser install chromium --with-deps
```

To use an existing Chromium or Chrome, set `BASHIRWEB_CHROMIUM_PATH` or `browser.executablePath` in
config. List detected engines with `bashirweb browser list`. In development sandboxes,
`pnpm setup:chromium-fallback` installs a portable build under `.cache/chromium/`.

### Permission errors on the data directory

The data directory (index, artifacts, sessions) must be writable by the running user. Check the
configured path with `bashirweb config` and ensure the process can write to it. On Linux/macOS the
data directory is created with restrictive permissions (0600 for storage-state files); make sure the
owner is correct:

```bash
chown -R "$USER" ~/.bashirweb   # or wherever your dataDir points
```

## Browser automation

### `AmbiguousElementError` on a click or fill

The element description matched multiple candidates. BashirWeb will not guess — this is intentional.
Narrow the match with `near`, `within`, or an explicit selector, or read `e.details.candidates` to
choose one explicitly. Ensure the target has an accessible name, label, role or placeholder the
ranking can use. Use `page.inspect()` (or `browser_inspect`) to list interactive elements and their
accessible names.

### A consequential action is denied

This is the security model working as intended. Consequential actions (purchases, deletions, payments,
publishing, sending messages, account changes) require an approval handler. Wire an `ApprovalManager`
to approve explicitly, or configure per-site rules for trusted domains. Denied actions are **never**
retried automatically. See [Security](security.md#approval).

### A click does nothing / the page is a SPA

For JavaScript-heavy sites, use the smart interaction (which waits for the element and the app to
settle) or enable rendering. If a navigation does not settle, increase the navigation timeout in
config (`browser.navigationTimeout`) and ensure the page signals load completion.

### Element found but not interactable (covered, disabled, read-only)

Check the element's state with `isEnabled`, `isEditable`, `isVisible`. Hidden or disabled elements
cannot be interacted with. Scroll the element into view, wait for it to become enabled, or target a
different element.

### Iframe or shadow-DOM content not found

Use `frameLocator` / `frame()` to scope into an iframe, and the smart interaction handles open shadow
roots automatically. For a specific iframe, `page.frame('name-or-url')` returns a `BashirFrame` you
can interact with.

### Persistent profile: "profile is already in use" / "Opening in existing browser session"

A persistent profile (`browsers.launchPersistent(dir)`) refuses to start when Chromium thinks the
profile is already in use. This happens when a previous run crashed or was killed and left a stale
singleton lock (`SingletonLock`, `SingletonCookie`, `SingletonSocket`) in the profile directory.

BashirWeb clears stale locks automatically before each launch: locks whose owning PID is no longer
alive are removed and the launch proceeds. If the lock is held by a **live** concurrent instance, the
launch is retried once after cleanup and then fails with a clear error. In that case:

- Stop the other BashirWeb/Chromium process using the same profile, then retry.
- Or launch against a different profile directory.
- Or call `cleanupStaleProfileLocks(dir)` (exported from `bashirweb`) to inspect and clear dead locks
  yourself before launching.

## Search and crawling

### Search returns nothing locally

The local index is empty until pages are crawled. Crawl first:

```bash
bashirweb crawl https://example.com
```

Then check `bashirweb status` for index stats and crawl history. If the crawl fetched nothing, check
robots.txt compliance for the seeds (a seed blocked by `robots.txt` is recorded as `blocked`), and
confirm the URLs are reachable.

### Crawl is too slow / hits rate limits

The crawler respects `robots.txt` crawl-delay and applies `perDomainDelay` by default. To go faster
on a site you own and are authorized to crawl, raise `concurrency` and lower `perDomainDelay` — but
always stay within the site's `robots.txt` and terms. BashirWeb does not bypass rate limits.

### Incremental crawl skips pages I expected to be re-fetched

With `incremental: true`, pages whose content hash matches the stored fingerprint are reported as
`unchanged` and skipped. If you changed a page but the crawl still skipped it, the content may not
have actually changed (the hash is over the fetched HTML), or the fingerprint is stale. Run a
non-incremental crawl to refresh fingerprints, or clear them.

## Agent and workflows

### Agent task won't resume

Resume works only from a non-running, non-completed state. If a step failed, fix its arguments and
call `engine.resume(task.id)` — it re-runs from the persisted cursor. If the task is stuck in
`running` after a crash, restart the process (the persisted cursor lets it pick up) or cancel it
explicitly.

### The planner returns non-JSON or invents tools

The agent engine validates planner output and rejects plans that invent tools; it is constrained to
the registered tool names, so a hallucinated tool fails fast rather than executing a wrong call. If
your local model produces malformed output, lower the temperature, give a clearer system prompt, or
bypass the planner with an explicit `steps` plan.

### Workflow resume fails with "no checkpoint"

Resume needs a prior `checkpoint` step. Add a `checkpoint` step at a sensible point in the workflow,
or pass `fromStart: true` to re-run from the beginning. See [Workflows](workflows.md#running-cancelling-resuming).

### MCP server hangs on startup

The MCP server speaks JSON-RPC over newline-delimited stdio. Make sure nothing else is reading or
writing the stdio pipes, and that stdout is not buffered. MCP runs in the **local** runtime only — it
is not available in remote/hosted mode.

## Build, tests and development

### Typecheck or lint fails after editing

Run `pnpm typecheck` and `pnpm lint` before committing. The docs check (`pnpm run docs`) also
typechecks every code block in the README and docs — if you added a snippet, make sure it is
self-contained or tagged `fragment`. See [Testing](testing.md) and [Contributing](../CONTRIBUTING.md).

### `pnpm run docs` fails with "packages are not built"

The docs checker imports the built packages. Run `pnpm build` first, then `pnpm run docs`.

### A single integration test fails on video recording

Video recording needs the `ffmpeg` binary: `bashirweb browser install ffmpeg`. This is an
environment dependency, not a code defect.

## Getting more help

When a problem persists, gather the following and include them in any report:

1. `bashirweb doctor --json` and `bashirweb status --json`.
2. The relevant logs (set `logging.level` to `debug`).
3. The exact command or code snippet that failed.
4. The BashirWeb version (`bashirweb version`) and Node version (`node --version`).

See [Security](security.md) for the safety model and [Architecture](architecture.md) for how the
runtime is structured — both often explain _why_ a behaviour happens.
