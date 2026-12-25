// stdio transport: one JSON-RPC message per line, in and out. This is what
// Claude Desktop, Cursor and most current clients use.

import { createInterface } from 'node:readline';

export function serveStdio(server) {
  const session = {};
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      return;
    }
    const response = await server.receive(message, session);
    if (response) process.stdout.write(JSON.stringify(response) + '\n');
  });
  rl.on('close', () => process.exit(0));
  process.stderr.write(`${server.serverInfo.name} ${server.serverInfo.version} listening on stdio\n`);
}
