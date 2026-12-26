// Streamable HTTP transport. Stateless: every request carries its own protocol
// version, so there is nothing to keep between requests and no session id.
// POST /mcp  -> JSON-RPC request in, JSON or SSE out
// GET  /mcp  -> 405, this server does not push unsolicited messages
// DELETE /mcp -> 405, no session to delete

import { createServer } from 'node:http';

const MAX_BODY = 1 << 20;

export function serveHttp(mcp, { port = 8787, host = '127.0.0.1' } = {}) {
  const sessions = new Map();

  const http = createServer(async (req, res) => {
    let url;
    try {
      // A fixed base: the Host header is attacker-controlled and an unparseable
      // one must not take the process down.
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unparseable request target' }));
      return;
    }
    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, server: mcp.serverInfo }));
      return;
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found; the endpoint is /mcp' }));
      return;
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST' });
      res.end(JSON.stringify({ error: 'this server is stateless; send a POST with a JSON-RPC message' }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' });
      res.end();
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    let message;
    try {
      message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }
    // The header and the _meta field must agree when both are present.
    const headerVersion = req.headers['mcp-protocol-version'];
    if (headerVersion && message.params && message.params._meta) {
      const metaVersion = message.params._meta['io.modelcontextprotocol/protocolVersion'];
      if (metaVersion && metaVersion !== headerVersion) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, error: { code: -32600, message: 'MCP-Protocol-Version header disagrees with params._meta' } }));
        return;
      }
    }
    // Legacy-era state only, and bounded: a client that invents a new session id
    // on every request must not be able to grow this map without limit.
    const sessionKey = req.headers['mcp-session-id'] || 'anonymous';
    let session = sessions.get(sessionKey);
    if (!session) {
      if (sessions.size >= 256) sessions.delete(sessions.keys().next().value);
      session = {};
      sessions.set(sessionKey, session);
    }
    const response = await mcp.receive(message, session);
    if (!response) {
      res.writeHead(202);
      res.end();
      return;
    }
    const wantsSse = (req.headers.accept || '').includes('text/event-stream');
    if (wantsSse) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
  });

  http.listen(port, host, () => {
    process.stderr.write(`${mcp.serverInfo.name} listening on http://${host}:${port}/mcp\n`);
  });
  return http;
}
