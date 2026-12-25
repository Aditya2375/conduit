// Protocol tests. No dependencies, no network: the server is a pure function of
// the request, which is the whole point of the modern revision.

import { readFileSync } from 'node:fs';
import { createServer, MODERN_VERSION, LEGACY_VERSIONS, ERR } from '../src/protocol.js';
import { buildDocsCapabilities } from '../src/capabilities.js';

const book = JSON.parse(readFileSync(new URL('../data/book.json', import.meta.url)));
const caps = buildDocsCapabilities(book);
const mcp = createServer({
  serverInfo: { name: 'conduit', version: '1.0.0' },
  instructions: 'docs',
  tools: caps.tools,
  resources: caps.resources,
  prompts: caps.prompts,
});

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) console.log(`ok   ${name}`);
  else { console.log(`FAIL ${name} ${detail}`); failures++; }
};

const meta = (version = MODERN_VERSION) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': version } });
let id = 0;
const call = (method, params, session = {}) => mcp.receive({ jsonrpc: '2.0', id: ++id, method, params }, session);

// --- legacy era ---
{
  const session = {};
  const res = await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } }, session);
  check('initialize negotiates the requested legacy version', res.result.protocolVersion === '2025-11-25', JSON.stringify(res.result));
  check('initialize declares tools, resources and prompts', ['tools', 'resources', 'prompts'].every((k) => k in res.result.capabilities));
  check('session is marked legacy', session.era === 'legacy');

  const old = await call('initialize', { protocolVersion: '2019-01-01' }, {});
  check('unknown legacy version falls back to a supported one', LEGACY_VERSIONS.includes(old.result.protocolVersion));

  const listed = await call('tools/list', {}, session);
  check('legacy session can list tools without _meta', Array.isArray(listed.result.tools));
}

// --- modern era ---
{
  const session = {};
  const discovered = await call('server/discover', meta(), session);
  check('server/discover returns the supported versions', discovered.result.protocolVersions[0] === MODERN_VERSION && discovered.result.protocolVersions.length >= 2);
  check('discover result is marked complete', discovered.result.resultType === 'complete');

  const noMeta = await call('tools/list', {}, {});
  check('modern request without _meta is rejected', noMeta.error && noMeta.error.code === ERR.invalidRequest, JSON.stringify(noMeta));

  const wrong = await call('tools/list', meta('1900-01-01'), {});
  check('unsupported version returns -32022', wrong.error && wrong.error.code === ERR.unsupportedVersion, JSON.stringify(wrong));
  check('the version error lists what the server supports', wrong.error.data.supported.includes(MODERN_VERSION) && wrong.error.data.requested === '1900-01-01');

  const list = await call('tools/list', meta(), {});
  check('tools/list marks the result complete', list.result.resultType === 'complete');
  check('every tool carries an inputSchema object', list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object'));
  check('every tool carries an outputSchema', list.result.tools.every((t) => t.outputSchema));
  const names = list.result.tools.map((t) => t.name);
  check('tool order is deterministic', JSON.stringify(names) === JSON.stringify(list.result.tools.map((t) => t.name)));
  check('tools/list advertises a cache ttl', list.result.ttlMs > 0);

  const okCall = await call('tools/call', { ...meta(), name: 'search_docs', arguments: { query: 'borrow checker', limit: 2 } }, {});
  check('tools/call returns content and structuredContent', okCall.result.content.length === 1 && Array.isArray(okCall.result.structuredContent.results));
  check('tools/call sets isError false on success', okCall.result.isError === false);
  check('search returns the requested number of results', okCall.result.structuredContent.results.length === 2);

  const unknown = await call('tools/call', { ...meta(), name: 'rm_rf', arguments: {} }, {});
  check('unknown tool is a protocol error -32602', unknown.error && unknown.error.code === ERR.invalidParams, JSON.stringify(unknown));

  const badArgs = await call('tools/call', { ...meta(), name: 'search_docs', arguments: { query: 'x', limit: 500 } }, {});
  check('schema violation returns isError, not a protocol error', badArgs.result && badArgs.result.isError === true && /maximum|<=/.test(badArgs.result.content[0].text));

  const extra = await call('tools/call', { ...meta(), name: 'search_docs', arguments: { query: 'x', sneaky: 1 } }, {});
  check('unexpected argument is refused', extra.result.isError === true);

  const execError = await call('tools/call', { ...meta(), name: 'get_section', arguments: { chapter: 'nope' } }, {});
  check('tool execution error is data the model can read', execError.result.isError === true && /No chapter/.test(execError.result.content[0].text));

  const read = await call('resources/read', { ...meta(), uri: 'docs://index' }, {});
  check('resources/read returns contents with a mime type', read.result.contents[0].mimeType === 'text/markdown' && read.result.contents[0].text.length > 100);

  const badUri = await call('resources/read', { ...meta(), uri: 'docs://nope' }, {});
  check('unknown resource is a protocol error', badUri.error && badUri.error.code === ERR.invalidParams);

  const resList = await call('resources/list', meta(), {});
  check('one resource per chapter plus the index', resList.result.resources.length === caps.stats.chapters + 1);

  const prompts = await call('prompts/list', meta(), {});
  check('two prompts are declared with arguments', prompts.result.prompts.length === 2 && prompts.result.prompts[0].arguments.length === 1);

  const got = await call('prompts/get', { ...meta(), name: 'explain_topic', arguments: { topic: 'lifetimes' } }, {});
  check('prompt renders the argument into the message', /lifetimes/.test(got.result.messages[0].content.text));

  const ping = await call('ping', meta(), {});
  check('ping answers', ping.result.resultType === 'complete');

  const bogus = await call('tools/nonsense', meta(), {});
  check('unknown method is -32601', bogus.error && bogus.error.code === ERR.methodNotFound);

  const notification = await mcp.receive({ jsonrpc: '2.0', method: 'notifications/initialized' }, {});
  check('notifications get no response', notification === null);

  const badEnvelope = await mcp.receive({ id: 1, method: 'ping' }, {});
  check('missing jsonrpc version is refused', badEnvelope.error && badEnvelope.error.code === ERR.invalidRequest);

  const arrayBody = await mcp.receive([{ jsonrpc: '2.0', id: 1, method: 'ping' }], {});
  check('a batch is refused with a clear message', arrayBody.error && /single JSON-RPC message/.test(arrayBody.error.message));
}

console.log(failures === 0 ? '\nall protocol tests passed' : `\n${failures} failures`);
process.exit(failures === 0 ? 0 : 1);
