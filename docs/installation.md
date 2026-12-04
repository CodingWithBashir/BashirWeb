# Installation

This page covers everything you need to get BashirWeb running on your machine: prerequisites,
package installation, browser setup, configuration, verification, and the common install variants
(local library, hosted server, Docker, from source).

## Requirements

- **Node.js 22.16 or newer on the 22.x line, or 24 or newer.** BashirWeb uses the built-in
  `node:sqlite` module, including FTS5, for its default search index. Node first bundles FTS5 in
  22.16.0 and 24.0.0; no 23.x release ships it. `bashirweb doctor` verifies this on startup.
- **A browser engine** for browser-automation features (pages, smart interaction, screenshots,
  traces). Search, crawling over HTTP, and extraction do **not** require a browser.
- **PostgreSQL** only if you choose the PostgreSQL index backend instead of the default SQLite.

## Install the package

```bash
npm install bashirweb
```

or with your preferred package manager:

```bash
pnpm add bashirweb
# or
yarn add bashirweb
# or
bun add bashirweb
```

BashirWeb is a single package that bundles the browser engine, search index, crawler, workflow
engine, agent tools and the hosted server. There are no native build steps — the SQLite backend
uses Node's built-in `node:sqlite`, so no `sqlite3` package or compilation is required.

## Install a browser

Browser automation needs a browser binary matching the bundled Playwright version. Install it with
the CLI:

```bash
npx bashirweb browser install                 # Chromium (default engine)
npx bashirweb browser install firefox webkit  # All three engines
npx bashirweb browser install chromium ffmpeg --with-deps   # Linux: also install system libraries (needs root)
```

`ffmpeg` is only needed for video recording (`recordVideo` / screencast to a file). If you already
have Chromium or Chrome installed, point BashirWeb at it instead:

```bash
# Option A: environment variable
export BASHIRWEB_CHROMIUM_PATH=/path/to/chrome

# Option B: config
# bashirweb.config.json
{ "browser": { "executablePath": "/path/to/chrome" } }
```

## Verify the installation

```bash
npx bashirweb doctor
```

`doctor` checks the Node version, SQLite FTS5 availability, browser engines, the data directory and
your config sources, and prints a report. A healthy install reports `ok` for each check. If a browser
is missing, the browser check reports `missing` and tells you the exact `browser install` command to
run.

## Initialize a project

Create a config file in the current directory:

```bash
npx bashirweb init
```

This writes `bashirweb.config.json` with the default configuration. Every key can be overridden by
an environment variable or a CLI flag. See [Configuration](configuration.md) for the full schema.

## First run

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();
try {
  const page = await bw.openPage('https://example.com');
  console.log(await page.title());
} finally {
  await bw.shutdown();
}
```

## Installation variants

### As a local library

The example above is the local-library usage: `new BashirWeb()` starts an in-process runtime with
its own browser manager, search index, crawler and workflow engine. This is the most common mode for
scripts, tests and applications.

### Against a hosted server

To use BashirWeb as a client of a hosted BashirWeb server (search, crawl, extract, pages, sessions,
workflows and agent tools over HTTP), construct it with the remote runtime:

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb({ runtime: 'remote', endpoint: 'https://api.example.com', token: process.env.BASHIRWEB_TOKEN }).initialize();
const results = await bw.search('query');
```

See [Server](server.md) for how to run the hosted API and [Remote SDK](server.md#remote-sdk) for
the client surface.

### Docker

A ready-to-run image is available, bundling Chromium, the dashboard and the CLI:

```bash
docker build -t bashirweb . -f docker/Dockerfile
docker run -p 7070:7070 -e BASHIRWEB_SERVER_TOKENS="your-token" bashirweb
```

The image runs as a non-root user, exposes the dashboard and HTTP API on port 7070, and includes a
healthcheck. See the `docker/` directory and [Server](server.md#docker) for the Compose profiles
(optional `searxng` and `postgres` services).

### From source

```bash
git clone https://github.com/CodingWithBashir/BashirWeb.git
cd BashirWeb
corepack enable
pnpm install
pnpm build
node packages/bashirweb/dist/cli/main.js doctor
```

The monorepo uses pnpm workspaces. `pnpm build` compiles every package and the dashboard. After a
build, the CLI runs from `packages/bashirweb/dist/cli/main.js`.

## Upgrading

```bash
npm install bashirweb@latest
npx bashirweb doctor   # re-verify after upgrading
```

The data directory (index, crawl history, artifacts) is independent of the package version, so an
upgrade does not require re-indexing. If a new version changes the index schema, BashirWeb
migrates it on startup. See [Changelog](../CHANGELOG.md) for breaking changes.

## Troubleshooting installs

If `doctor` reports problems, see [Troubleshooting](troubleshooting.md) for the most common
install-time issues (missing FTS5, browser not found, permission errors, data-directory problems).
