import type { SnapshotV2 } from '../../shared/contracts';
import {
  graphForSnapshot,
  mcpAffected,
  mcpGodNodes,
  mcpNeighbors,
  mcpShortestPath,
  resolveMcpEntity,
  MCP_AFFECTED_DEFAULT_DEPTH,
  MCP_GOD_NODES_DEFAULT_TOP_K,
  MCP_GOD_NODE_MIN_DEGREE,
  MCP_NEIGHBORS_DEFAULT_DEPTH,
  MCP_SHORTEST_PATH_DEFAULT_MAX_HOPS,
  type McpEntityCandidate,
  type McpGraph,
} from './mcp-graph';

/**
 * Minimal MCP (Model Context Protocol) server for the Explorer graph, spoken
 * as JSON-RPC 2.0 over newline-delimited JSON on injected streams (stdio in
 * production, PassThrough in tests). No external MCP package: the protocol
 * surface used by AI assistants (initialize / ping / tools/list / tools/call)
 * is a small, stable subset implemented by hand.
 *
 * Token budget: tool payloads are capped at ~2000 tokens (chars/4 heuristic).
 * Oversized payloads are trimmed from their largest arrays and flagged with
 * `truncated: true` — clients must treat a truncated result as partial and
 * narrow the query (smaller depth / topK) instead of assuming completeness.
 */

export const MCP_DEFAULT_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_NAME = 'github-memory-explorer';
/** ~2000 tokens at the chars/4 heuristic. */
export const MCP_TOKEN_BUDGET_CHARS = 8000;

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_INTERNAL_ERROR = -32603;

type JsonRpcId = string | number | null;

interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
}

class InvalidParamsError extends Error {}

class ToolExecutionError extends Error {}

export interface McpServerInfo {
  readonly name: string;
  readonly version: string;
}

export interface McpServerOptions {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  readonly loadSnapshot: () => Promise<SnapshotV2>;
  readonly serverInfo?: McpServerInfo;
  readonly protocolVersion?: string;
  /** Diagnostic sink for internal errors; must never write to `output`. */
  readonly onError?: (error: unknown) => void;
}

export interface McpServer {
  close(): void;
}

/**
 * Opt-in gate for the stdio MCP server. Enabled when the environment sets
 * EXPLORER_MCP=1 or the process is launched with `--mcp`. Disabled by
 * default so the desktop app's behavior is unchanged.
 */
export function isMcpServerEnabled(
  env: NodeJS.ProcessEnv,
  argv: readonly string[],
): boolean {
  return env.EXPLORER_MCP === '1' || argv.includes('--mcp');
}

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;

function sanitizeString(value: string): string {
  return value.replace(CONTROL_CHARS, '');
}

/** Deep-sanitizes every string in the outgoing payload (control chars out). */
function sanitizeValue(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeString(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) clean[key] = sanitizeValue(entry);
    return clean;
  }
  return value;
}

interface LocatedArray {
  readonly array: unknown[];
  readonly path: string;
}

function collectArrays(value: unknown, path: string, into: LocatedArray[]): void {
  if (Array.isArray(value)) {
    into.push({ array: value, path });
    value.forEach((entry, index) => collectArrays(entry, `${path}[${index}]`, into));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      collectArrays(entry, path.length === 0 ? key : `${path}.${key}`, into);
    }
  }
}

/**
 * Enforces the token budget by repeatedly halving the largest array in the
 * payload until the serialized size fits. Sets `truncated: true` plus the
 * number of omitted entries so the client knows the result is partial.
 */
function enforceTokenBudget(payload: unknown): unknown {
  const fits = (value: unknown): boolean => JSON.stringify(value).length <= MCP_TOKEN_BUDGET_CHARS;
  if (fits(payload)) return payload;
  const clone = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  let omitted = 0;
  let guard = 0;
  while (!fits(clone) && guard < 1000) {
    guard += 1;
    const arrays: LocatedArray[] = [];
    collectArrays(clone, '', arrays);
    arrays.sort((left, right) => right.array.length - left.array.length);
    const largest = arrays[0];
    if (largest === undefined || largest.array.length <= 1) break;
    const remove = Math.max(1, Math.ceil(largest.array.length / 2));
    largest.array.splice(largest.array.length - remove, remove);
    omitted += remove;
  }
  clone.truncated = true;
  if (omitted > 0) clone.omitted = omitted;
  return clone;
}

interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

const ID_OR_LABEL_SCHEMA: Record<string, unknown> = {
  type: 'string',
  description: 'Exact entity id, or a label resolved exact → prefix → substring. '
    + 'Ambiguous labels return a candidate list instead of guessing.',
};

const TOOL_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([
  {
    name: 'graph_stats',
    description: 'Snapshot overview: entity/relationship counts and a per-type histogram. '
      + 'Call this first to size the graph before drilling in.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_node',
    description: 'Resolve one entity by id or label. Returns the entity with its degree, '
      + 'an explicit candidate list when the label is ambiguous, or status not-found.',
    inputSchema: {
      type: 'object',
      properties: { idOrLabel: ID_OR_LABEL_SCHEMA },
      required: ['idOrLabel'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_neighbors',
    description: 'Undirected BFS neighborhood around a node. Returns an explicit node/edge '
      + 'set (never the induced subgraph). Default depth 1; keep depth small — results are '
      + 'token-budgeted and truncated when too large.',
    inputSchema: {
      type: 'object',
      properties: {
        id: ID_OR_LABEL_SCHEMA,
        depth: { type: 'integer', minimum: 1, default: MCP_NEIGHBORS_DEFAULT_DEPTH },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'shortest_path',
    description: 'Shortest undirected path between two nodes (BFS, deterministic). '
      + 'path is null when no route exists within maxHops (default 8) — that is a fact '
      + 'about the graph, not an error.',
    inputSchema: {
      type: 'object',
      properties: {
        a: ID_OR_LABEL_SCHEMA,
        b: ID_OR_LABEL_SCHEMA,
        maxHops: { type: 'integer', minimum: 1, default: MCP_SHORTEST_PATH_DEFAULT_MAX_HOPS },
      },
      required: ['a', 'b'],
      additionalProperties: false,
    },
  },
  {
    name: 'affected',
    description: 'Reverse traversal: who depends on this node (inbound edges, transitively). '
      + 'Use for "what breaks if X changes". Default depth 2.',
    inputSchema: {
      type: 'object',
      properties: {
        id: ID_OR_LABEL_SCHEMA,
        depth: { type: 'integer', minimum: 1, default: MCP_AFFECTED_DEFAULT_DEPTH },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'god_nodes',
    description: `Top-K highest-degree semantic hubs (degree >= ${MCP_GOD_NODE_MIN_DEGREE}), `
      + 'excluding mechanical hubs (file/artifact/activityBucket). Good entry points '
      + 'for exploring an unfamiliar graph.',
    inputSchema: {
      type: 'object',
      properties: { topK: { type: 'integer', minimum: 1, default: MCP_GOD_NODES_DEFAULT_TOP_K } },
      additionalProperties: false,
    },
  },
]);

function requireObjectArguments(value: unknown, tool: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidParamsError(`${tool}: arguments must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireString(args: Record<string, unknown>, name: string, tool: string): string {
  const value = args[name];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidParamsError(`${tool}: ${name} must be a non-empty string`);
  }
  return value;
}

function optionalPositiveInteger(
  args: Record<string, unknown>,
  name: string,
  fallback: number,
  tool: string,
): number {
  const value = args[name];
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new InvalidParamsError(`${tool}: ${name} must be a positive integer`);
  }
  return value as number;
}

function resolveOperand(
  graph: McpGraph,
  raw: string,
  operand: string,
): { status: 'ok'; id: string } | { status: 'ambiguous'; operand: string; candidates: readonly McpEntityCandidate[] } {
  const resolution = resolveMcpEntity(graph, raw);
  if (resolution.status === 'ok') return { status: 'ok', id: resolution.id };
  if (resolution.status === 'ambiguous') {
    return { status: 'ambiguous', operand, candidates: resolution.candidates };
  }
  throw new ToolExecutionError(`${operand} not found in the snapshot graph: ${raw}`);
}

async function callTool(
  loadSnapshot: () => Promise<SnapshotV2>,
  name: string,
  rawArguments: unknown,
): Promise<unknown> {
  const tool = TOOL_DEFINITIONS.find((definition) => definition.name === name);
  if (tool === undefined) throw new InvalidParamsError(`unknown tool: ${name}`);
  const args = requireObjectArguments(rawArguments, name);
  const snapshot = await loadSnapshot();
  const graph = graphForSnapshot(snapshot);

  switch (name) {
    case 'graph_stats': {
      const byType: Record<string, number> = {};
      for (const entity of snapshot.entities) {
        byType[entity.type] = (byType[entity.type] ?? 0) + 1;
      }
      return {
        status: 'ok',
        entities: snapshot.entities.length,
        relationships: snapshot.relationships.length,
        byType,
      };
    }
    case 'get_node': {
      const idOrLabel = requireString(args, 'idOrLabel', name);
      const resolution = resolveMcpEntity(graph, idOrLabel);
      if (resolution.status === 'not-found') return { status: 'not-found', query: idOrLabel };
      if (resolution.status === 'ambiguous') {
        return { status: 'ambiguous', query: idOrLabel, candidates: resolution.candidates };
      }
      const entity = graph.entitiesById.get(resolution.id)!;
      return { status: 'ok', node: { ...entity, degree: graph.degree(resolution.id) } };
    }
    case 'get_neighbors': {
      const id = requireString(args, 'id', name);
      const depth = optionalPositiveInteger(args, 'depth', MCP_NEIGHBORS_DEFAULT_DEPTH, name);
      const seed = resolveOperand(graph, id, 'id');
      if (seed.status === 'ambiguous') return seed;
      const result = mcpNeighbors(graph, seed.id, depth);
      return { status: 'ok', seed: result.nodes.find((node) => node.depth === 0) ?? null, ...result };
    }
    case 'shortest_path': {
      const a = requireString(args, 'a', name);
      const b = requireString(args, 'b', name);
      const maxHops = optionalPositiveInteger(args, 'maxHops', MCP_SHORTEST_PATH_DEFAULT_MAX_HOPS, name);
      const source = resolveOperand(graph, a, 'a');
      if (source.status === 'ambiguous') return source;
      const target = resolveOperand(graph, b, 'b');
      if (target.status === 'ambiguous') return target;
      const path = mcpShortestPath(graph, source.id, target.id, maxHops);
      return { status: 'ok', path };
    }
    case 'affected': {
      const id = requireString(args, 'id', name);
      const depth = optionalPositiveInteger(args, 'depth', MCP_AFFECTED_DEFAULT_DEPTH, name);
      const target = resolveOperand(graph, id, 'id');
      if (target.status === 'ambiguous') return target;
      return { status: 'ok', ...mcpAffected(graph, target.id, depth) };
    }
    case 'god_nodes': {
      const topK = optionalPositiveInteger(args, 'topK', MCP_GOD_NODES_DEFAULT_TOP_K, name);
      return { status: 'ok', minDegree: MCP_GOD_NODE_MIN_DEGREE, nodes: mcpGodNodes(graph, topK) };
    }
    default:
      throw new InvalidParamsError(`unknown tool: ${name}`);
  }
}

export function createMcpServer(options: McpServerOptions): McpServer {
  const serverInfo: McpServerInfo = options.serverInfo
    ?? { name: MCP_SERVER_NAME, version: '2.0.0' };
  const protocolVersion = options.protocolVersion ?? MCP_DEFAULT_PROTOCOL_VERSION;
  const onError = options.onError ?? (() => undefined);

  const send = (message: Record<string, unknown>): void => {
    options.output.write(`${JSON.stringify(message)}\n`);
  };

  const respondError = (id: JsonRpcId, code: number, message: string): void => {
    const error: JsonRpcErrorObject = { code, message };
    send({ jsonrpc: '2.0', id, error });
  };

  const respondResult = (id: JsonRpcId, result: unknown): void => {
    send({ jsonrpc: '2.0', id, result });
  };

  const handleToolCall = async (id: JsonRpcId, params: Record<string, unknown>): Promise<void> => {
    const name = params.name;
    if (typeof name !== 'string' || name.length === 0) {
      respondError(id, JSONRPC_INVALID_PARAMS, 'tools/call: params.name must be a non-empty string');
      return;
    }
    try {
      const payload = await callTool(options.loadSnapshot, name, params.arguments);
      const budgeted = enforceTokenBudget(sanitizeValue(payload));
      respondResult(id, {
        content: [{ type: 'text', text: JSON.stringify(budgeted) }],
      });
    } catch (error) {
      if (error instanceof InvalidParamsError) {
        respondError(id, JSONRPC_INVALID_PARAMS, error.message);
        return;
      }
      if (error instanceof ToolExecutionError) {
        respondResult(id, {
          content: [{ type: 'text', text: error.message }],
          isError: true,
        });
        return;
      }
      onError(error);
      respondError(id, JSONRPC_INTERNAL_ERROR, 'internal error while executing the tool');
    }
  };

  const dispatch = (id: JsonRpcId, method: string, params: unknown): void => {
    switch (method) {
      case 'initialize':
        respondResult(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
        });
        return;
      case 'ping':
        respondResult(id, {});
        return;
      case 'tools/list':
        respondResult(id, { tools: TOOL_DEFINITIONS });
        return;
      case 'tools/call':
        if (params === null || typeof params !== 'object' || Array.isArray(params)) {
          respondError(id, JSONRPC_INVALID_PARAMS, 'tools/call: params must be an object');
          return;
        }
        void handleToolCall(id, params as Record<string, unknown>);
        return;
      default:
        respondError(id, JSONRPC_METHOD_NOT_FOUND, `method not found: ${method}`);
    }
  };

  const handleMessage = (value: unknown): void => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      respondError(null, JSONRPC_INVALID_REQUEST, 'request must be a JSON-RPC object');
      return;
    }
    const request = value as Record<string, unknown>;
    if (request.jsonrpc !== '2.0') {
      respondError(null, JSONRPC_INVALID_REQUEST, 'jsonrpc must be "2.0"');
      return;
    }
    if (typeof request.method !== 'string' || request.method.length === 0) {
      respondError(null, JSONRPC_INVALID_REQUEST, 'method must be a non-empty string');
      return;
    }
    const hasId = typeof request.id === 'string' || typeof request.id === 'number';
    if (!hasId) {
      // JSON-RPC notification: never answered. notifications/initialized and
      // any other notification are intentionally ignored.
      return;
    }
    dispatch(request.id as string | number, request.method, request.params);
  };

  let buffer = '';
  const onData = (chunk: unknown): void => {
    buffer += typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf8');
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const text = line.replace(/\r$/u, '');
      if (text.trim().length === 0) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        respondError(null, JSONRPC_PARSE_ERROR, 'parse error: line is not valid JSON');
        continue;
      }
      try {
        handleMessage(parsed);
      } catch (error) {
        onError(error);
      }
    }
  };

  options.input.on('data', onData);

  return {
    close() {
      options.input.removeListener('data', onData);
    },
  };
}
