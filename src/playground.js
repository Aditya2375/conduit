// conduit — the page. The same protocol module the Node server uses runs here,
// so the frames on screen are the frames a real client would exchange.

import { createServer, MODERN_VERSION, LEGACY_VERSIONS } from './protocol.js';
import { buildDocsCapabilities } from './capabilities.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let mcp = null;
let caps = null;
let era = 'modern';
let session = {};
let nextId = 1;
let lastResource = 'docs://index';
let connected = false;

const CLIENT = { name: 'conduit-console', version: '1.0.0' };

function meta() {
  return {
    'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
    'io.modelcontextprotocol/clientInfo': CLIENT,
    'io.modelcontextprotocol/clientCapabilities': { roots: { listChanged: false } },
  };
}

/* ---------- frames ---------- */

function addFrame(dir, payload, ms, note) {
  const node = document.createElement('div');
  node.className = `frame ${dir}`;
  const arrow = dir === 'client' ? '→' : '←';
  const who = dir === 'client' ? 'client' : 'server';
  node.innerHTML = `
    <div class="who"><span class="arrow">${arrow}</span>${who}${ms !== undefined ? `<span class="ms">${ms} ms</span>` : ''}</div>
    <pre>${esc(JSON.stringify(payload, null, 2))}</pre>
    ${note ? `<div class="note">${note}</div>` : ''}`;
  const ledger = $('#ledger');
  if (ledger.dataset.empty !== 'no') { ledger.innerHTML = ''; ledger.dataset.empty = 'no'; }
  ledger.appendChild(node);
  ledger.scrollTop = ledger.scrollHeight;
}

/* ---------- sending ---------- */

async function send(method, params, { note, quiet } = {}) {
  const id = nextId++;
  const frame = { jsonrpc: '2.0', id, method, params: params || {} };
  if (era === 'modern' && method !== 'initialize' && !('_meta' in frame.params)) frame.params._meta = meta();
  addFrame('client', frame, undefined, note);
  const started = performance.now();
  const response = await mcp.receive(frame, session);
  const ms = Math.round((performance.now() - started) * 10) / 10;
  if (response) {
    addFrame('server', response, ms);
    if (!quiet) decode(method, response);
  } else {
    addFrame('server', { note: 'no response: this is a notification' }, ms);
  }
  return response;
}

/* ---------- decoding ---------- */

function decode(method, response) {
  const el = $('#decoded');
  $('#decoded-kind').textContent = method;
  if (response.error) {
    el.innerHTML = `<div class="err">error ${response.error.code}: ${esc(response.error.message)}</div>` +
      (response.error.data ? `<div style="margin-top:8px">${esc(JSON.stringify(response.error.data, null, 2))}</div>` : '');
    return;
  }
  const r = response.result;
  if (method === 'server/discover' || method === 'initialize') {
    el.innerHTML = `<div class="kv">
      <dt>server</dt><dd>${esc(r.serverInfo.name)} ${esc(r.serverInfo.version)}</dd>
      <dt>${r.protocolVersions ? 'versions' : 'version'}</dt><dd>${esc((r.protocolVersions || [r.protocolVersion]).join(', '))}</dd>
      <dt>capabilities</dt><dd>${esc(Object.keys(r.capabilities).join(', '))}</dd>
    </div><div style="margin-top:10px;color:var(--dimmer)">${esc(r.instructions || '')}</div>`;
    return;
  }
  if (method === 'tools/list') {
    el.innerHTML = r.tools.map((t) => `<div class="tool-item"><div class="n">${esc(t.name)}</div><div class="d">${esc(t.description)}</div></div>`).join('') +
      `<div style="color:var(--dimmer);margin-top:6px">ttlMs ${r.ttlMs}, cacheScope ${esc(r.cacheScope)}</div>`;
    return;
  }
  if (method === 'tools/call') {
    const text = (r.content || []).map((c) => c.text).join('\n');
    el.innerHTML = `<div>${r.isError ? '<span class="badge" style="color:#ff8080;border-color:#ff8080">isError</span>' : '<span class="badge cyan">ok</span>'}</div>
      <div style="margin-top:8px;white-space:pre-wrap">${esc(text.slice(0, 1400))}</div>
      ${r.structuredContent ? `<div style="margin-top:10px;color:var(--dimmer)">structuredContent: ${esc(Object.keys(r.structuredContent).join(', '))}</div>` : ''}`;
    return;
  }
  if (method === 'resources/read') {
    const c = r.contents[0];
    el.innerHTML = `<div><span class="badge magenta">${esc(c.mimeType)}</span> <span style="color:var(--dimmer)">${esc(c.uri)}</span></div>
      <div style="margin-top:8px;white-space:pre-wrap">${esc((c.text || '').slice(0, 900))}${c.text && c.text.length > 900 ? '\n…' : ''}</div>`;
    return;
  }
  if (method === 'prompts/get') {
    el.innerHTML = r.messages.map((m) => `<div><span class="badge cyan">${esc(m.role)}</span></div><div style="margin:6px 0 10px;white-space:pre-wrap">${esc(m.content.text)}</div>`).join('');
    return;
  }
  el.innerHTML = `<pre style="margin:0;white-space:pre-wrap">${esc(JSON.stringify(r, null, 2).slice(0, 1200))}</pre>`;
}

/* ---------- session ---------- */

async function openSession() {
  session = {};
  nextId = 1;
  connected = false;
  $('#ledger').innerHTML = '';
  $('#ledger').dataset.empty = 'no';
  $('#m-era').textContent = era === 'modern' ? MODERN_VERSION : LEGACY_VERSIONS[0];
  if (era === 'modern') {
    await send('server/discover', {}, { note: 'Optional in the new revision, but it is how a client learns which versions the server supports.' });
    $('#conn-note').textContent = 'Modern session: no handshake. Every following request repeats the version and client identity in _meta.';
  } else {
    const res = await send('initialize', {
      protocolVersion: LEGACY_VERSIONS[0],
      capabilities: { roots: { listChanged: false } },
      clientInfo: CLIENT,
    }, { note: 'The legacy handshake. The server answers with the version it will speak.' });
    addFrame('client', { jsonrpc: '2.0', method: 'notifications/initialized' });
    await mcp.receive({ jsonrpc: '2.0', method: 'notifications/initialized' }, session);
    $('#conn-note').textContent = `Legacy session on ${res.result.protocolVersion}: the connection now remembers what was negotiated.`;
  }
  connected = true;
  $('#conn-state').textContent = 'open';
  $('#conn-state').className = 'ok';
  refreshTools();
}

async function refreshTools() {
  const res = await send('tools/list', {}, { quiet: true });
  const tools = res.result.tools;
  $('#m-tools').textContent = String(tools.length);
  $('#tool-list').innerHTML = tools.map((t) => `<div class="tool-item"><div class="n">${esc(t.name)}</div><div class="d">${esc(t.description)}</div></div>`).join('');
  $('#m-server').textContent = 'conduit 1.0.0';
  $('#m-res').textContent = String(caps.resources.length);
}

/* ---------- methods ---------- */

const METHODS = [
  { label: 'tools/list', method: 'tools/list', params: {} },
  { label: 'tools/call', method: 'tools/call', params: () => ({ name: $('#tool-name').value.trim(), arguments: parseArgs() }) },
  { label: 'resources/list', method: 'resources/list', params: {} },
  { label: 'resources/read', method: 'resources/read', params: () => ({ uri: lastResource }) },
  { label: 'prompts/list', method: 'prompts/list', params: {} },
  { label: 'prompts/get', method: 'prompts/get', params: () => ({ name: 'explain_topic', arguments: { topic: 'ownership' } }) },
  { label: 'ping', method: 'ping', params: {} },
  { label: 'unknown tool', method: 'tools/call', params: () => ({ name: 'rm_rf', arguments: {} }), note: 'Unknown tools are protocol errors, code -32602.' },
  { label: 'bad arguments', method: 'tools/call', params: () => ({ name: 'search_docs', arguments: { query: 'ownership', limit: 500 } }), note: 'Schema violations come back as isError, so the model can correct itself.' },
  { label: 'no _meta', method: 'tools/list', params: {}, stripMeta: true, note: 'Modern requests without _meta are rejected: the server cannot tell which revision is being spoken.' },
  { label: 'wrong version', method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } }, note: 'Unsupported versions get -32022 with the list the server does support.' },
];

function parseArgs() {
  try {
    return JSON.parse($('#tool-args').value || '{}');
  } catch {
    return {};
  }
}

function renderMethods() {
  $('#methods').innerHTML = METHODS.map((m, i) => `<button data-i="${i}">${esc(m.label)}<span>${esc(m.method)}</span></button>`).join('');
  document.querySelectorAll('#methods button').forEach((b) => b.addEventListener('click', async () => {
    if (!connected) await openSession();
    const m = METHODS[Number(b.dataset.i)];
    const params = typeof m.params === 'function' ? m.params() : { ...m.params };
    if (m.stripMeta) {
      // This failure only exists in the modern era. A legacy connection is
      // supposed to serve requests without _meta, so the demo would silently
      // succeed; open a modern session first and say so.
      if (session.era === 'legacy') {
        session = {};
        await send('server/discover', {}, { quiet: true });
        $('#conn-note').textContent = 'A modern session was opened for this request: without _meta the server cannot tell which revision is being spoken.';
      }
      const id = nextId++;
      const frame = { jsonrpc: '2.0', id, method: m.method, params };
      addFrame('client', frame, undefined, m.note);
      const started = performance.now();
      const res = await mcp.receive(frame, session);
      addFrame('server', res, Math.round((performance.now() - started) * 10) / 10);
      decode(m.method, res);
      return;
    }
    const res = await send(m.method, params, { note: m.note });
    if (m.method === 'resources/list') {
      lastResource = res.result.resources[0].uri;
    }
  }));
}

/* ---------- play ---------- */

async function playSession() {
  $('#play').disabled = true;
  await openSession();
  await new Promise((r) => setTimeout(r, 500));
  await send('tools/list', {});
  await new Promise((r) => setTimeout(r, 500));
  await send('tools/call', { name: 'search_docs', arguments: { query: 'borrow checker', limit: 2 } });
  await new Promise((r) => setTimeout(r, 500));
  await send('tools/call', { name: 'get_section', arguments: { chapter: 'ch04-02-references-and-borrowing', maxChars: 600 } });
  await new Promise((r) => setTimeout(r, 400));
  await send('resources/read', { uri: 'docs://index' });
  $('#play').disabled = false;
}

/* ---------- boot ---------- */

async function boot() {
  const book = await (await fetch('data/book.json')).json();
  caps = buildDocsCapabilities(book);
  mcp = createServer({
    serverInfo: { name: 'conduit', version: '1.0.0' },
    instructions: `Documentation server over ${caps.stats.chapters} chapters of The Rust Programming Language. Use search_docs to find a chapter, get_section to read it, and cite chapter ids in answers.`,
    tools: caps.tools,
    resources: caps.resources,
    prompts: caps.prompts,
  });
  $('#m-res').textContent = String(caps.resources.length);
  $('#server-kv').innerHTML = `<dt>name</dt><dd>conduit 1.0.0</dd>
    <dt>versions</dt><dd>${MODERN_VERSION}, ${LEGACY_VERSIONS[0]}</dd>
    <dt>chapters</dt><dd>${caps.stats.chapters}</dd>
    <dt>chunks</dt><dd>${caps.stats.chunks}</dd>`;
  renderMethods();
  // Open a modern session on arrival so a visitor sees real frames immediately
  // instead of an empty ledger.
  await openSession();
}

$('#era-modern').addEventListener('click', () => {
  era = 'modern';
  $('#era-modern').classList.add('on');
  $('#era-legacy').classList.remove('on');
  connected = false;
  $('#conn-state').textContent = 'closed';
  $('#conn-state').className = '';
  openSession();
});
$('#era-legacy').addEventListener('click', () => {
  era = 'legacy';
  $('#era-legacy').classList.add('on');
  $('#era-modern').classList.remove('on');
  connected = false;
  $('#conn-state').textContent = 'closed';
  $('#conn-state').className = '';
  openSession();
});
$('#connect').addEventListener('click', openSession);
$('#play').addEventListener('click', playSession);
$('#clear').addEventListener('click', () => { $('#ledger').innerHTML = ''; $('#ledger').dataset.empty = 'no'; });

boot().catch((err) => {
  $('#decoded').innerHTML = `<div class="err">could not start: ${esc(err.message)}</div>`;
});
