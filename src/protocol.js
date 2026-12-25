// A dual-era Model Context Protocol server core.
//
// Modern era (2026-07-28): no handshake. Every request carries its version and
// client identity in params._meta, and the server answers statelessly.
// Legacy era (2025-11-25 and earlier): the client sends `initialize` first and
// the connection remembers what was negotiated.
//
// Both live here, because a server that only speaks the new revision is useless
// to every client that exists today, and a server that only speaks the old one
// is already behind.

export const MODERN_VERSION = '2026-07-28';
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const SUPPORTED = [MODERN_VERSION, ...LEGACY_VERSIONS];

export const ERR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unsupportedVersion: -32022,
};

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CLIENT = 'io.modelcontextprotocol/clientInfo';
const META_CAPS = 'io.modelcontextprotocol/clientCapabilities';

export class ProtocolError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export function createServer({ serverInfo, tools = [], resources = [], prompts = [], instructions = '' }) {
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const resourceMap = new Map(resources.map((r) => [r.uri, r]));
  const promptMap = new Map(prompts.map((p) => [p.name, p]));

  function capabilities() {
    const caps = {};
    if (tools.length) caps.tools = { listChanged: false };
    if (resources.length) caps.resources = { subscribe: false, listChanged: false };
    if (prompts.length) caps.prompts = { listChanged: false };
    return caps;
  }

  function discover() {
    return {
      resultType: 'complete',
      protocolVersions: SUPPORTED,
      capabilities: capabilities(),
      serverInfo,
      instructions,
    };
  }

  function versionOf(params) {
    const meta = params && params._meta;
    if (!meta) return null;
    const v = meta[META_VERSION];
    return typeof v === 'string' ? v : null;
  }

  function requireModern(params) {
    const version = versionOf(params);
    if (!version) {
      throw new ProtocolError(ERR.invalidRequest, `missing required _meta.${META_VERSION}; this server speaks 2026-07-28 per-request metadata (call server/discover first, or use initialize for 2025-11-25 and earlier)`);
    }
    if (!SUPPORTED.includes(version)) {
      throw new ProtocolError(ERR.unsupportedVersion, 'Unsupported protocol version', { supported: SUPPORTED, requested: version });
    }
    return version;
  }

  function listTools() {
    return {
      resultType: 'complete',
      tools: tools.map((t) => ({
        name: t.name,
        ...(t.title ? { title: t.title } : {}),
        description: t.description,
        inputSchema: t.inputSchema,
        ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
        ...(t.annotations ? { annotations: t.annotations } : {}),
      })),
      ttlMs: 300000,
      cacheScope: 'public',
    };
  }

  async function callTool(params) {
    const name = params && params.name;
    const tool = toolMap.get(name);
    if (!tool) throw new ProtocolError(ERR.invalidParams, `Unknown tool: ${name}`);
    const args = params.arguments || {};
    const problem = validate(tool.inputSchema, args);
    if (problem) {
      return { resultType: 'complete', content: [{ type: 'text', text: `Invalid arguments: ${problem}` }], isError: true };
    }
    try {
      const value = await tool.run(args);
      const structured = value && value.structured !== undefined ? value.structured : value;
      const text = value && value.text !== undefined ? value.text : JSON.stringify(structured, null, 2);
      const result = { resultType: 'complete', content: [{ type: 'text', text }], isError: false };
      if (tool.outputSchema) result.structuredContent = structured;
      return result;
    } catch (err) {
      // Tool execution errors are data, not protocol failures: the model can read
      // them and try again with different arguments.
      return { resultType: 'complete', content: [{ type: 'text', text: err.message }], isError: true };
    }
  }

  function readResource(params) {
    const uri = params && params.uri;
    const res = resourceMap.get(uri);
    if (!res) throw new ProtocolError(ERR.invalidParams, `Resource not found: ${uri}`);
    return {
      resultType: 'complete',
      contents: [{ uri: res.uri, mimeType: res.mimeType || 'text/markdown', text: res.text }],
    };
  }

  function getPrompt(params) {
    const prompt = promptMap.get(params && params.name);
    if (!prompt) throw new ProtocolError(ERR.invalidParams, `Unknown prompt: ${params && params.name}`);
    return { resultType: 'complete', ...prompt.render(params.arguments || {}) };
  }

  // One request in, one response or notification out. `session` carries the era.
  async function handle(message, session = {}) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      throw new ProtocolError(ERR.invalidRequest, 'expected a single JSON-RPC message');
    }
    const { id, method, params } = message;
    if (message.jsonrpc !== '2.0') throw new ProtocolError(ERR.invalidRequest, 'jsonrpc must be "2.0"');
    if (typeof method !== 'string') throw new ProtocolError(ERR.invalidRequest, 'method must be a string');
    const isNotification = id === undefined;

    // --- legacy era ---
    if (method === 'initialize') {
      const requested = params && params.protocolVersion;
      const version = LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0];
      session.era = 'legacy';
      session.version = version;
      return {
        jsonrpc: '2.0',
        id,
        result: { protocolVersion: version, capabilities: capabilities(), serverInfo, ...(instructions ? { instructions } : {}) },
      };
    }
    if (method.startsWith('notifications/')) return null;

    // --- modern era ---
    if (method === 'server/discover') {
      session.era = 'modern';
      return { jsonrpc: '2.0', id, result: discover() };
    }
    // A connection opened with initialize stays legacy: its requests carry no
    // _meta, and demanding one would break every client that exists today.
    if (session.era !== 'legacy' || versionOf(params)) {
      const version = requireModern(params);
      session.era = 'modern';
      session.version = version;
    }

    switch (method) {
      case 'ping':
        return { jsonrpc: '2.0', id, result: { resultType: 'complete' } };
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: listTools() };
      case 'tools/call':
        return { jsonrpc: '2.0', id, result: await callTool(params) };
      case 'resources/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resultType: 'complete',
            resources: resources.map((r) => ({ uri: r.uri, name: r.name, title: r.title, mimeType: r.mimeType || 'text/markdown', description: r.description })),
          },
        };
      case 'resources/read':
        return { jsonrpc: '2.0', id, result: readResource(params) };
      case 'prompts/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resultType: 'complete',
            prompts: prompts.map((p) => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments || [] })),
          },
        };
      case 'prompts/get':
        return { jsonrpc: '2.0', id, result: getPrompt(params) };
      default:
        throw new ProtocolError(ERR.methodNotFound, `Method not found: ${method}`);
    }
  }

  // Wraps handle() with the JSON-RPC envelope rules.
  async function receive(message, session) {
    try {
      return await handle(message, session);
    } catch (err) {
      const code = err instanceof ProtocolError ? err.code : ERR.internal;
      const body = { jsonrpc: '2.0', id: message && message.id !== undefined ? message.id : null, error: { code, message: err.message } };
      if (err.data) body.error.data = err.data;
      return body;
    }
  }

  return { handle, receive, discover, listTools, callTool, capabilities, serverInfo };
}

// Minimal JSON Schema subset: types, required, enums, numeric bounds, string length.
export function validate(schema, value) {
  if (!schema || schema.type !== 'object') return null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'arguments must be an object';
  const props = schema.properties || {};
  for (const key of Object.keys(value)) {
    if (!(key in props) && schema.additionalProperties === false) return `unexpected argument "${key}"`;
  }
  for (const [key, spec] of Object.entries(props)) {
    const v = value[key];
    if (v === undefined) {
      if ((schema.required || []).includes(key)) return `missing required argument "${key}"`;
      continue;
    }
    if (spec.type === 'string' && typeof v !== 'string') return `"${key}" must be a string`;
    if (spec.type === 'integer' && !Number.isInteger(v)) return `"${key}" must be an integer`;
    if (spec.type === 'number' && typeof v !== 'number') return `"${key}" must be a number`;
    if (spec.type === 'boolean' && typeof v !== 'boolean') return `"${key}" must be a boolean`;
    if (spec.enum && !spec.enum.includes(v)) return `"${key}" must be one of ${spec.enum.join(', ')}`;
    if (typeof v === 'number') {
      if (spec.minimum !== undefined && v < spec.minimum) return `"${key}" must be >= ${spec.minimum}`;
      if (spec.maximum !== undefined && v > spec.maximum) return `"${key}" must be <= ${spec.maximum}`;
    }
    if (typeof v === 'string') {
      if (spec.minLength !== undefined && v.length < spec.minLength) return `"${key}" is too short`;
      if (spec.maxLength !== undefined && v.length > spec.maxLength) return `"${key}" is too long`;
    }
  }
  return null;
}
