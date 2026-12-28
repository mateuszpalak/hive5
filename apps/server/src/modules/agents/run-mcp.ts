import type { FastifyReply, FastifyRequest } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { RUN_TOKEN_PREFIX, type Id } from '@hive/contracts';
import type { ToolCallContext, ToolDefinition, ToolResult } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { hmac, randomToken } from '../../sdk.ts';
import { deleteExpiredRunTokens, expireRunTokens, insertRunToken, runIdForToken } from './runtime-repo.ts';

export const RUN_MCP_PATH = '/mcp/run';
export const RUN_TOKEN_GRACE_SECONDS = 15 * 60;
const RUN_TOKEN_TTL_MS = 7 * 24 * 3600_000;
export const LONG_RUNNING_TOOLS: ReadonlySet<string> = new Set(['request_decision', 'request_approval', 'browser_check']);
export const KEEPALIVE_MS = 20_000;

export function callsLongRunningTool(body: unknown, mayWaitForPerson: ReadonlySet<string> = LONG_RUNNING_TOOLS): boolean {
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  return messages.some((m) => {
    if (!m || typeof m !== 'object') return false;
    const { method, params } = m as { method?: unknown; params?: unknown };
    const name = params && typeof params === 'object' ? (params as { name?: unknown }).name : undefined;
    return method === 'tools/call' && typeof name === 'string' && (LONG_RUNNING_TOOLS.has(name) || mayWaitForPerson.has(name));
  });
}

export interface RunToolSet {
  tools: ToolDefinition[];
  context: ToolCallContext;
}

export class RunTokens {
  readonly #ctx: ModuleContext;
  constructor(ctx: ModuleContext) {
    this.#ctx = ctx;
  }

  #hash(token: string): string {
    return hmac(this.#ctx.config.sessionSecret, `run:${token}`);
  }

  async issue(runId: Id, ttlMs = RUN_TOKEN_TTL_MS): Promise<{ token: string; expiresAt: string }> {
    const token = randomToken(32, RUN_TOKEN_PREFIX);
    const expiresAt = new Date(Date.now() + ttlMs);
    await insertRunToken(this.#ctx.db, { tokenHash: this.#hash(token), runId, expiresAt });
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async resolve(token: string): Promise<Id | null> {
    if (!token.startsWith(RUN_TOKEN_PREFIX) || token.length > 200) return null;
    return runIdForToken(this.#ctx.db, this.#hash(token));
  }

  async finish(runId: Id): Promise<void> {
    await expireRunTokens(this.#ctx.db, runId, RUN_TOKEN_GRACE_SECONDS);
  }

  async discard(runId: Id): Promise<void> {
    await expireRunTokens(this.#ctx.db, runId, 0);
  }

  async cleanup(): Promise<number> {
    return deleteExpiredRunTokens(this.#ctx.db);
  }
}

export function runMcpUrl(ctx: Pick<ModuleContext, 'config'>): string {
  return `${ctx.config.baseUrl.replace(/\/+$/, '')}${RUN_MCP_PATH}`;
}

function argumentSchema(def: ToolDefinition): z.ZodObject {
  return def.inputSchema instanceof z.ZodObject ? def.inputSchema : z.object({ input: def.inputSchema });
}

export function argumentsOf(def: ToolDefinition, input: unknown): unknown {
  return def.inputSchema instanceof z.ZodObject ? input : { input };
}

function handlerInput(def: ToolDefinition, args: unknown) {
  return def.inputSchema.safeParse(def.inputSchema instanceof z.ZodObject ? args : (args as { input?: unknown } | undefined)?.input);
}

export function acceptedInput(def: ToolDefinition, rawArguments: unknown): { ok: true; input: unknown } | { ok: false } {
  const args = argumentSchema(def).safeParse(rawArguments ?? {});
  const input = args.success ? handlerInput(def, args.data) : null;
  return input?.success ? { ok: true, input: input.data } : { ok: false };
}

function toText(result: ToolResult): string {
  return typeof result.content === 'string' ? result.content : JSON.stringify(result.content, null, 2);
}

export function buildRunMcpServer(set: RunToolSet, signal: AbortSignal): McpServer {
  const server = new McpServer({ name: 'hive', version: '1.0.0' }, { instructions: 'Hive5 tools: organization knowledge, memory, tasks, team chat and approvals.' });
  for (const def of set.tools) {
    server.registerTool(def.name, { description: def.description, inputSchema: argumentSchema(def), annotations: { readOnlyHint: def.readOnly === true, openWorldHint: false } }, (async (
      args: unknown,
    ) => {
      const parsed = handlerInput(def, args);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
        return { content: [{ type: 'text', text: `Invalid arguments of the tool ${def.name}: ${issues}` }], isError: true };
      }
      try {
        const out = await def.handler(parsed.data, { ...set.context, signal });
        const images = (out.images ?? []).map((i) => ({ type: 'image' as const, data: i.dataBase64, mimeType: i.mimeType }));
        return { content: [{ type: 'text', text: toText(out) }, ...images], ...(out.isError ? { isError: true } : {}) };
      } catch (err) {
        return { content: [{ type: 'text', text: `Error of the tool ${def.name}: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
      }
    }) as never);
  }
  return server;
}

function bearer(req: FastifyRequest): string | null {
  const m = req.headers.authorization ? /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization) : null;
  return m?.[1] ?? null;
}

function rpcError(reply: FastifyReply, status: number, message: string, code = -32001) {
  if (status === 401) reply.header('www-authenticate', 'Bearer realm="hive-run"');
  return reply.status(status).send({ jsonrpc: '2.0', error: { code, message }, id: null });
}

export function registerRunMcp(ctx: ModuleContext, deps: { tokens: RunTokens; toolsFor: (runId: Id) => Promise<RunToolSet | null> }): void {
  ctx.rootApp.post(RUN_MCP_PATH, { config: { rateLimit: { max: 1200, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = bearer(req);
    if (!token) return rpcError(reply, 401, 'Missing run token');
    const runId = await deps.tokens.resolve(token);
    if (!runId) return rpcError(reply, 401, 'The run token is invalid or expired');
    const set = await deps.toolsFor(runId);
    if (!set) return rpcError(reply, 410, 'This run has already ended', -32002);

    const abort = new AbortController();
    const server = buildRunMcpServer(set, abort.signal);
    const streaming = callsLongRunningTool(req.body, new Set(set.tools.filter((tool) => !tool.readOnly).map((tool) => tool.name)));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: !streaming });
    reply.hijack();
    const keepalive = streaming
      ? setInterval(() => {
          const res = reply.raw;
          if (res.headersSent && !res.writableEnded) res.write(': keepalive\n\n');
        }, KEEPALIVE_MS)
      : null;
    keepalive?.unref();
    reply.raw.on('close', () => {
      if (keepalive) clearInterval(keepalive);
      abort.abort();
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      ctx.log.error({ err, runId }, 'run MCP request failed');
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Server error' }, id: null }));
      }
    }
  });
  const notAllowed = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('allow', 'POST');
    return rpcError(reply, 405, 'Method not allowed; the run MCP is stateless (POST only)', -32000);
  };
  ctx.rootApp.get(RUN_MCP_PATH, notAllowed);
  ctx.rootApp.delete(RUN_MCP_PATH, notAllowed);
}
