import type { FastifyReply, FastifyRequest } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { RUN_TOKEN_PREFIX, type Id } from '@hive/contracts';
import type { ToolCallContext, ToolDefinition, ToolResult } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { hmac, randomToken } from '../../sdk.ts';
import { deleteExpiredRunTokens, expireRunTokens, insertRunToken, runIdForToken } from './runtime-repo.ts';

/**
 * Run-scoped MCP (docs/HIVE5-CORE.md §11.4): `POST /mcp/run` with `Authorization: Bearer hive_run_…`
 * serves exactly the tools of one agent run (Hive5 tools + the agent's app tools) with the acting
 * user's rights. Used by agent sessions outside this process: hive5-core sessions on the server and
 * device runners. Stateless streamable HTTP (JSON responses), like the knowledge module's `/mcp`.
 */

export const RUN_MCP_PATH = '/mcp/run';
/** tokens stay valid this long after the run finished (late tool results) */
export const RUN_TOKEN_GRACE_SECONDS = 15 * 60;
/** hard upper bound of a run token's life */
const RUN_TOKEN_TTL_MS = 7 * 24 * 3600_000;
/**
 * Tools that wait for a person (PLQ-432). Their calls are answered as an SSE stream with a comment
 * line every KEEPALIVE_MS: HTTP clients (Node's fetch: 300 s headers / body timeouts, proxies) would
 * otherwise drop a JSON response that only arrives once someone decides.
 */
export const LONG_RUNNING_TOOLS: ReadonlySet<string> = new Set(['request_decision', 'request_approval']);
export const KEEPALIVE_MS = 20_000;

/** Is this JSON-RPC body (or batch) a call of a tool that waits for a person? */
export function callsLongRunningTool(body: unknown): boolean {
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  return messages.some((m) => {
    if (!m || typeof m !== 'object') return false;
    const { method, params } = m as { method?: unknown; params?: unknown };
    const name = params && typeof params === 'object' ? (params as { name?: unknown }).name : undefined;
    return method === 'tools/call' && typeof name === 'string' && LONG_RUNNING_TOOLS.has(name);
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

  /** the run finished: its tokens expire after the grace period */
  async finish(runId: Id): Promise<void> {
    await expireRunTokens(this.#ctx.db, runId, RUN_TOKEN_GRACE_SECONDS);
  }

  async cleanup(): Promise<number> {
    return deleteExpiredRunTokens(this.#ctx.db);
  }
}

/** Absolute URL of /mcp/run for sessions on this machine (hive5-core) and for devices (public URL). */
export function runMcpUrls(ctx: ModuleContext, env: NodeJS.ProcessEnv = process.env): { local: string; public: string } {
  const local = env['HIVE5_CORE_MCP_URL'] || `http://127.0.0.1:${ctx.config.port}${RUN_MCP_PATH}`;
  return { local, public: `${ctx.config.baseUrl.replace(/\/+$/, '')}${RUN_MCP_PATH}` };
}

function toText(result: ToolResult): string {
  return typeof result.content === 'string' ? result.content : JSON.stringify(result.content, null, 2);
}

/** MCP server exposing one run's tools (exported for tests). */
export function buildRunMcpServer(set: RunToolSet, signal: AbortSignal): McpServer {
  const server = new McpServer({ name: 'hive', version: '1.0.0' }, { instructions: 'Narzędzia Hive5: wiedza organizacji, pamięć, zadania, czat zespołu i akceptacje.' });
  for (const def of set.tools) {
    const isObject = def.inputSchema instanceof z.ZodObject;
    const schema = isObject ? (def.inputSchema as z.ZodObject) : z.object({ input: def.inputSchema });
    server.registerTool(def.name, { description: def.description, inputSchema: schema, annotations: { readOnlyHint: def.readOnly === true, openWorldHint: false } }, (async (args: unknown) => {
      const raw = isObject ? args : (args as { input?: unknown } | undefined)?.input;
      const parsed = def.inputSchema.safeParse(raw);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
        return { content: [{ type: 'text', text: `Niepoprawne argumenty narzędzia ${def.name}: ${issues}` }], isError: true };
      }
      try {
        const out = await def.handler(parsed.data, { ...set.context, signal });
        return { content: [{ type: 'text', text: toText(out) }], ...(out.isError ? { isError: true } : {}) };
      } catch (err) {
        return { content: [{ type: 'text', text: `Błąd narzędzia ${def.name}: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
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

/** Register POST /mcp/run. `toolsFor` returns null when the run is not active anymore. */
export function registerRunMcp(ctx: ModuleContext, deps: { tokens: RunTokens; toolsFor: (runId: Id) => Promise<RunToolSet | null> }): void {
  ctx.rootApp.post(RUN_MCP_PATH, { config: { rateLimit: { max: 1200, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = bearer(req);
    if (!token) return rpcError(reply, 401, 'Brak tokenu przebiegu');
    const runId = await deps.tokens.resolve(token);
    if (!runId) return rpcError(reply, 401, 'Token przebiegu jest nieprawidłowy albo wygasł');
    const set = await deps.toolsFor(runId);
    if (!set) return rpcError(reply, 410, 'Ten przebieg już się zakończył', -32002);

    const abort = new AbortController();
    const server = buildRunMcpServer(set, abort.signal);
    const streaming = callsLongRunningTool(req.body);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: !streaming });
    reply.hijack();
    const keepalive = streaming
      ? setInterval(() => {
          const res = reply.raw;
          // an SSE comment between events: ignored by every SSE parser, keeps the connection busy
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
        reply.raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Błąd serwera' }, id: null }));
      }
    }
  });
  const notAllowed = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('allow', 'POST');
    return rpcError(reply, 405, 'Metoda niedozwolona — MCP przebiegu działa bezstanowo (tylko POST)', -32000);
  };
  ctx.rootApp.get(RUN_MCP_PATH, notAllowed);
  ctx.rootApp.delete(RUN_MCP_PATH, notAllowed);
}
