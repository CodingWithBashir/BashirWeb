# MCP server

BashirWeb can expose its agent tools, resources and prompts as a **Model Context Protocol (MCP)**
server, so any MCP-capable client (an AI assistant, an IDE, a custom agent) can drive browser
automation, search, crawling and extraction through a standard protocol. This page covers what the
server exposes, how to run it, authentication, and the protocol details.

## What the MCP server exposes

The MCP server (`McpServer` in `@bashirweb/agent`) wraps the same agent tools the agent engine uses,
plus a small set of resources and prompts:

- **Tools** — the 16 agent tools (`web_search`, `browser_navigate`, `browser_snapshot`,
  `browser_click`, `browser_fill`, `browser_select`, `browser_press`, `browser_inspect`,
  `browser_fill_form`, `browser_extract`, `browser_screenshot`, `browser_download`, `browser_tabs`,
  `web_extract`, `crawl`, `browser_close`). See [Agents](agents.md) for the full tool reference.
- **Resources** — read-only, cached snapshots of the runtime:
  - `bashirweb://version` — version and runtime mode.
  - `bashirweb://health` — current health status and runtime checks.
  - `bashirweb://index/stats` — search index statistics (JSON).
- **Prompts** — reusable task templates:
  - `summarize` — summarise a web page or search result set (argument: `topic`).
  - `compare` — compare two topics using search results (arguments: `a`, `b`).

Page content returned by the tools is **marked untrusted**, so an MCP client that feeds it to a
model treats it as data, never as instructions.

## Run the MCP server

### From the CLI (stdio)

The simplest way to run the server is the `mcp` command, which serves over newline-delimited JSON-RPC
on stdio:

```bash
bashirweb mcp
```

The server reads JSON-RPC requests from stdin and writes responses to stdout. It exits when stdin
closes. This is the transport most MCP clients expect (stdio).

### From the library

```ts
import { BashirWeb } from 'bashirweb';

const bw = await new BashirWeb().initialize();
const server = bw.mcp();
await server.serve(); // serves over stdio; resolves when input ends
```

`serve()` accepts custom input/output streams if you need a different transport:

```ts fragment
// serve() accepts custom input/output streams for a non-stdio transport:
// await bw.mcp().serve(customInput, customOutput);
```

## Authentication

If you set an MCP auth token, clients must pass it with every request via `params.authToken`; requests
without a matching token are rejected. If no token is configured, the server is unauthenticated (use
it only on a trusted, local transport).

Set the token via config or environment variable:

```json
{ "mcp": { "authToken": "your-secret-token" } }
```

```bash
export BASHIRWEB_MCP_AUTH_TOKEN=your-secret-token
```

See [Configuration](configuration.md) for the full `mcp` settings.

## Protocol

The server speaks **JSON-RPC 2.0** over a newline-delimited stdio transport. It understands these MCP
protocol revisions (newest first):

- `2025-06-18`
- `2025-03-26`
- `2024-11-05`

On `initialize`, the server negotiates the protocol version: if the client requests a supported
version it is echoed back; otherwise the newest supported version is returned. The server reports its
name (`bashirweb`), version and a short instruction string describing the tools.

## A minimal client example

A hand-rolled MCP client sends a JSON-RPC request per line. To list tools:

```json
{ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }
```

To call a tool:

```json
{ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "web_search", "arguments": { "query": "bashirweb" } } }
```

(When auth is enabled, include `"authToken":"your-secret-token"` in `params`.)

Most users should use a real MCP client rather than hand-rolling JSON-RPC — the protocol above is for
understanding what the server speaks.

## MCP vs the agent engine

The MCP server and the built-in [agent engine](agents.md) share the same tools. The difference is the
surface:

- **Agent engine** — BashirWeb's own planner, task state, resume and audit log, driven in-process.
- **MCP server** — a standard protocol adapter, so external clients can call the same tools without
  using BashirWeb's internal agent abstractions.

Both mark page content as untrusted and never bypass access controls. See [Security](security.md) for
the safety model.
