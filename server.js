#!/usr/bin/env node
// conduit — an MCP server over the Rust book.
//
//   node server.js               stdio (for Claude Desktop, Cursor, and friends)
//   node server.js --http 8787   Streamable HTTP at /mcp
//
// Speaks both protocol eras: the 2026-07-28 per-request metadata revision and the
// 2025-11-25 initialize handshake that current clients still use.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createServer, MODERN_VERSION, LEGACY_VERSIONS } from './src/protocol.js';
import { buildDocsCapabilities } from './src/capabilities.js';
import { serveStdio } from './src/stdio.js';
import { serveHttp } from './src/http.js';

const here = dirname(fileURLToPath(import.meta.url));
const book = JSON.parse(readFileSync(join(here, 'data', 'book.json'), 'utf8'));
const caps = buildDocsCapabilities(book);

export const mcp = createServer({
  serverInfo: { name: 'conduit', version: '1.0.0' },
  instructions: `Documentation server over ${caps.stats.chapters} chapters of The Rust Programming Language. Use search_docs to find a chapter, get_section to read it, and cite chapter ids in answers.`,
  tools: caps.tools,
  resources: caps.resources,
  prompts: caps.prompts,
});

const args = process.argv.slice(2);
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  if (args[0] === '--http') {
    serveHttp(mcp, { port: Number(args[1] || 8787) });
  } else if (args[0] === '--versions') {
    console.log(JSON.stringify({ modern: MODERN_VERSION, legacy: LEGACY_VERSIONS }, null, 2));
  } else {
    serveStdio(mcp);
  }
}
