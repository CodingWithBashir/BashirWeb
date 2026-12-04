# Getting started

## Requirements

- Node.js **22.16 or newer on the 22.x line, or 24 or newer**. BashirWeb uses the built-in `node:sqlite` module, including FTS5, for its search index. Node first bundles FTS5 in 22.16.0 and 24.0.0, and no 23.x release has it; `bashirweb doctor` checks this.
- A browser for automation features. Search, crawling and extraction over HTTP do not need one.

## Install

```bash
npm install bashirweb
npx bashirweb browser install            # Chromium for the bundled Playwright version
npx bashirweb browser install --with-deps chromium   # Linux: also installs system libraries (needs root)
npx bashirweb doctor
```

To use an existing Chromium or Chrome instead, set `BASHIRWEB_CHROMIUM_PATH` or `browser.executablePath`.

## First script

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();
try {
  const page = await bw.openPage('https://example.com');
  console.log(await page.title());
  const doc = await page.extract({ format: 'json' });
  console.log(doc.headings, doc.links.length);
  const shot = await page.screenshot({ fullPage: true });
  console.log(`${shot.width}x${shot.height}`);
} finally {
  await bw.shutdown(); // closes browsers, the egress proxy, databases and timers
}
```

`initialize()` resolves configuration and prepares the data directory (`./.bashirweb` by default). Browsers launch lazily on first use and are shared between sessions.

## Configuration

Configuration is merged in this order, later sources winning:

1. built-in defaults
2. a config file in the working directory: `bashirweb.config.{ts,mts,js,mjs,json}` (create one with `npx bashirweb init`)
3. `BASHIRWEB_*` environment variables
4. the `config` option passed to `new BashirWeb({ config })`

```ts
import { BashirWeb } from 'bashirweb';

const bw = new BashirWeb({
  configFile: false, // skip file discovery
  env: false, // ignore BASHIRWEB_* variables
  config: { browser: { headless: false }, crawler: { perDomainDelay: 1000 } },
});
```

Invalid values fail fast with a `ConfigurationError` that names the offending path. The full reference is in [configuration.md](configuration.md).

## Core concepts

Three objects carry most of the work:

- **`BashirWeb` (the facade).** The single entry point. It owns the runtime and exposes search,
  crawl, extract, pages, sessions, workflows and the agent. Construct it, call `initialize()`, use it,
  and call `shutdown()` when done.
- **`BashirPage` (a page).** A browser tab. Navigate with `goto`, interact with `click`/`fill`/smart
  actions, read content with `extract`/`inspect`, and capture `screenshot`s. Pages are isolated; open
  as many as you need.
- **The index.** Search and crawl results are stored in a local index (SQLite FTS5 by default, or
  PostgreSQL). Crawl to populate it; search to query it.

## A guided tour

### Navigate and read

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();
try {
  const page = await bw.openPage('https://example.com');
  console.log(await page.title());
  const doc = await page.extract({ format: 'json' });
  console.log(doc.headings, doc.links.length);
  const shot = await page.screenshot({ fullPage: true });
  console.log(`${shot.width}x${shot.height}`);
} finally {
  await bw.shutdown(); // closes browsers, the egress proxy, databases and timers
}
```

`initialize()` resolves configuration and prepares the data directory (`./.bashirweb` by default).
Browsers launch lazily on first use and are shared between sessions.

### Interact with smart actions

Describe elements by their visible label or role; BashirWeb resolves them deterministically and
refuses to guess when the match is ambiguous:

```ts fragment
await page.goto('https://example.com/login');
await page.smart.fill({ text: 'Email' }, 'you@example.com');
await page.smart.fill({ text: 'Password' }, 'your-password', { sensitive: true });
await page.smart.click({ text: 'Log in' });
```

### Crawl and search your own index

```ts fragment
await bw.crawl({ seeds: ['https://example.com'], maxDepth: 2, maxPages: 50 });
const results = await bw.search('example', { limit: 10 });
for (const r of results.results) console.log(r.title, r.url);
```

### Extract from a URL

```ts fragment
const doc = await bw.extract('https://example.com/article');
console.log(doc.title, doc.wordCount, doc.markdown.slice(0, 100));
```

### Automate with a workflow

```ts fragment
const run = await bw.workflows.run({
  id: 'demo',
  name: 'Demo',
  steps: [
    { type: 'navigate', url: 'https://example.com' },
    { type: 'extract', format: 'json' },
  ],
});
console.log(run.status, run.vars);
```

## Local vs remote runtime

```ts
import { BashirWeb } from 'bashirweb';

const local = new BashirWeb(); // browsers run in this process
const remote = new BashirWeb({ runtime: 'remote', endpoint: 'http://127.0.0.1:7070', token: process.env.BASHIRWEB_TOKEN });
```

Both expose the same page API (`goto`, `click`, `smart.*`, `extract`, `screenshot` and so on). Features that only make sense in-process, such as raw adapter access or event subscriptions on page objects, are local-only. See [server.md](server.md#local-only-features).

## Next steps

- Run the [examples](../examples/README.md). They work offline against a bundled demo site.
- Learn the [smart interaction model](browser.md#smart-interaction).
- [Crawl and search](search.md) your own index.
- Read the [security model](security.md) before running against untrusted sites or exposing the server.
