# conduit

A Model Context Protocol server over *The Rust Programming Language*, with a console that shows
every JSON-RPC frame. Zero dependencies, one file to run, and it speaks both protocol eras: the
`2026-07-28` revision where every request carries its own version and identity, and the
`2025-11-25` initialize handshake that every current client still opens with.

**Live console:** https://aditya2375.github.io/conduit/

```bash
node server.js                # stdio, for Claude Desktop and Cursor
node server.js --http 8787    # Streamable HTTP at /mcp
node tests/protocol.test.mjs  # 28 assertions, no dependencies
```

## Why both eras

The current revision removed the handshake. Every request now carries
`_meta["io.modelcontextprotocol/protocolVersion"]`, plus client info and capabilities, and the
server answers statelessly. Servers MUST implement `server/discover`; an unsupported version gets
JSON-RPC error `-32022` listing the versions the server does support.

That is a better protocol. It is also unusable on its own today, because every shipping client
still sends `initialize` first. A modern-only server answers that with an error, and a legacy client
has no fall-forward: the user sees a dead connection. So this server is dual-era and picks its
behaviour from how the client opens:

| client opens with | server does |
| --- | --- |
| `initialize` | answers with the negotiated legacy version, then serves that connection without `_meta` |
| `server/discover` | returns versions, capabilities and server info; later requests are served statelessly |
| a modern request, no prior call | served, provided the `_meta` version is supported |
| a modern request with no `_meta` | `-32600`, with a message naming both paths |

## What it serves

Three tools, each with an `inputSchema` and an `outputSchema`:

- `search_docs {query, limit}` — BM25 over 1,505 chunks of the book
- `get_section {chapter, maxChars}` — one chapter, capped so it fits a context window
- `list_sections {}` — every chapter id and title

One resource per chapter (`docs://ch04-01-what-is-ownership`) plus `docs://index`, and two prompts
(`explain_topic`, `find_counterexample`) that render instructions into a message.

Error handling follows the spec's split: an unknown tool is a protocol error (`-32602`), while bad
arguments and tool failures come back as `isError: true` with text the model can read and act on.
That distinction is the difference between a client that gives up and a model that retries with a
smaller `limit`.

## Connect a client

Claude Desktop (`claude_desktop_config.json`) or Cursor (`mcp.json`):

```json
{
  "mcpServers": {
    "conduit": {
      "command": "node",
      "args": ["/absolute/path/to/conduit/server.js"]
    }
  }
}
```

Over HTTP, point a client at `http://127.0.0.1:8787/mcp`. The endpoint is stateless: `GET` and
`DELETE` return `405` on purpose, and a `MCP-Protocol-Version` header that disagrees with
`params._meta` is a `400`.

## The console

The page runs the same `src/protocol.js` the Node server does, in the browser, and renders both
directions of each exchange. Open a session in either era, then send individual requests —
including the three failure cases: an unknown tool, arguments that break the schema, a request with
no `_meta`, and a request claiming version `1900-01-01`.

## Tests

```bash
node tests/protocol.test.mjs
```

Legacy negotiation and fallback; discovery; a modern request without `_meta` rejected; `-32022`
with the supported list; deterministic tool order; `inputSchema` and `outputSchema` on every tool;
`resultType: complete`; `tools/call` with both content and `structuredContent`; unknown tool as a
protocol error; schema violation as `isError`; unexpected argument refused; tool execution error as
readable data; resources list and read; unknown resource; prompts list and render; ping; unknown
method; notifications get no response; bad envelope; batch refused.

## If someone asks how it was built

- **Why not the official SDK?** Because the SDK hides the frames, and the frames are the thing worth
  understanding. The protocol is JSON-RPC 2.0 with a small method table; writing it by hand is a
  day, and it makes the compatibility problem obvious instead of mysterious.
- **How do you know it is compatible?** The dual-era matrix in the spec is the test plan: legacy
  client to dual-era server, modern client to dual-era server, and the two error paths that a
  wrong-era client hits. Each is an assertion in `tests/protocol.test.mjs`.
- **What is missing?** `subscriptions/listen` for `list_changed`, the input-required round trip for
  elicitation, pagination cursors, and OAuth. The first two are the next step; the tool list does
  not change at runtime, so `listChanged` is honestly `false`.

## Licence

MIT. Corpus: *The Rust Programming Language*, MIT OR Apache-2.0, © The Rust Project Developers.
