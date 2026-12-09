import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  A2A_PROTOCOL_VERSION,
  A2A_VERSION_HEADER,
  AgentCard,
  Extensions,
  HTTP_EXTENSION_HEADER,
  SSE_HEADERS,
  Task,
  TaskState,
  formatSSEErrorEvent,
  formatSSEEvent,
  type ListTasksRequest,
  type ListTasksResponse,
} from '@a2a-js/sdk';
import {
  AgentEvent,
  DefaultExecutionEventBusManager,
  DefaultRequestHandler,
  JsonRpcTransportHandler,
  ServerCallContext,
  validateVersion,
  type AgentExecutor,
  type ExecutionEventBus,
  type RequestContext,
  type TaskStore,
  type User,
} from '@a2a-js/sdk/server';
import { LegacyJsonRpcTransportHandler } from '@a2a-js/sdk/compat/v0_3/server';
import { apiErrorBody, type Agent, type AgentRunHandle, type Id, type RunStatus } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { buildAgentCard, cardToJson, cardToLegacyJson, humanize, LEGACY_PROTOCOL_VERSION, skillId, type AdvertisedSkill } from './card.ts';
import { agentMessage, fromSdkState, partsToText, textPart } from './mapping.ts';
import * as repo from './repo.ts';

/** Authenticated A2A caller: a Hive5 user (API token owner) talking to one published agent. */
export class HiveA2AUser implements User {
  readonly userId: Id;
  readonly orgId: Id;
  readonly agentId: Id;
  readonly displayName: string;
  constructor(input: { userId: Id; orgId: Id; agentId: Id; displayName: string }) {
    this.userId = input.userId;
    this.orgId = input.orgId;
    this.agentId = input.agentId;
    this.displayName = input.displayName;
  }
  get isAuthenticated(): boolean {
    return true;
  }
  /** scope key of the SDK's in-memory event buses */
  get userName(): string {
    return this.userId;
  }
}

function caller(context: ServerCallContext): HiveA2AUser {
  const user = context.user;
  if (!(user instanceof HiveA2AUser)) throw new Error('A2A call without a Hive5 user');
  return user;
}

/**
 * TaskStore of @a2a-js/sdk on Postgres (`a2a_server_tasks`). Every task belongs to the token
 * owner and the published agent: other users get "task not found". The task is stored as text
 * JSON (the db client's camel-case transform would rewrite jsonb keys, e.g. inside data parts).
 */
export class PgTaskStore implements TaskStore {
  readonly #ctx: ModuleContext;
  constructor(ctx: ModuleContext) {
    this.#ctx = ctx;
  }

  async save(task: Task, context: ServerCallContext): Promise<void> {
    const u = caller(context);
    const json = JSON.stringify(Task.toJSON(task));
    const state = fromSdkState(task.status?.state);
    await this.#ctx.db`
      INSERT INTO a2a_server_tasks (id, agent_id, org_id, user_id, context_id, state, task)
      VALUES (${task.id}, ${u.agentId}, ${u.orgId}, ${u.userId}, ${task.contextId}, ${state}, ${json}::text::jsonb)
      ON CONFLICT (id) DO UPDATE SET state = excluded.state, task = excluded.task, context_id = excluded.context_id
      WHERE a2a_server_tasks.user_id = excluded.user_id AND a2a_server_tasks.agent_id = excluded.agent_id`;
  }

  async load(taskId: string, context: ServerCallContext): Promise<Task | undefined> {
    const u = caller(context);
    const [row] = await this.#ctx.db<{ json: string }[]>`
      SELECT task::text AS json FROM a2a_server_tasks WHERE id = ${taskId} AND user_id = ${u.userId} AND agent_id = ${u.agentId}`;
    return row ? Task.fromJSON(JSON.parse(row.json)) : undefined;
  }

  async list(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
    const u = caller(context);
    const db = this.#ctx.db;
    const pageSize = Math.min(Math.max(params.pageSize ?? 50, 1), 100);
    const offset = Math.max(Number.parseInt(params.pageToken || '0', 10) || 0, 0);
    const state = params.status ? fromSdkState(params.status) : null;
    const where = db`agent_id = ${u.agentId} AND user_id = ${u.userId}
      ${params.contextId ? db`AND context_id = ${params.contextId}` : db``}
      ${state ? db`AND state = ${state}` : db``}`;
    const [count] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM a2a_server_tasks WHERE ${where}`;
    const rows = await db<{ json: string }[]>`
      SELECT task::text AS json FROM a2a_server_tasks WHERE ${where} ORDER BY updated_at DESC LIMIT ${pageSize} OFFSET ${offset}`;
    const total = count?.n ?? 0;
    const tasks = rows.map((r) => {
      const t = Task.fromJSON(JSON.parse(r.json));
      if (params.historyLength !== undefined) t.history = params.historyLength > 0 ? t.history.slice(-params.historyLength) : [];
      if (!params.includeArtifacts) t.artifacts = [];
      return t;
    });
    return { tasks, nextPageToken: offset + rows.length < total ? String(offset + rows.length) : '', pageSize, totalSize: total };
  }
}

/** Hive5 run status → final SDK state. */
function finalState(status: RunStatus): TaskState {
  switch (status) {
    case 'succeeded':
      return TaskState.TASK_STATE_COMPLETED;
    case 'cancelled':
      return TaskState.TASK_STATE_CANCELED;
    default:
      return TaskState.TASK_STATE_FAILED;
  }
}

/**
 * Executes A2A messages as Hive5 agent runs (`ctx.services.agents.runAgent`) on behalf of the
 * token owner. One A2A context = one Hive5 conversation (`conversationKey`), so follow-up
 * messages resume the same provider session.
 */
export class HiveAgentExecutor implements AgentExecutor {
  readonly #ctx: ModuleContext;
  readonly #running = new Map<string, AgentRunHandle>();
  constructor(ctx: ModuleContext) {
    this.#ctx = ctx;
  }

  get runningCount(): number {
    return this.#running.size;
  }

  execute = async (rc: RequestContext, bus: ExecutionEventBus): Promise<void> => {
    const u = caller(rc.context);
    const { taskId, contextId } = rc;
    const now = () => new Date().toISOString();
    const status = (state: TaskState, text?: string, metadata?: Record<string, unknown>) =>
      bus.publish(
        AgentEvent.statusUpdate({
          taskId,
          contextId,
          status: { state, message: text ? agentMessage({ text, taskId, contextId }) : undefined, timestamp: now() },
          metadata,
        }),
      );

    if (rc.task) {
      bus.publish(AgentEvent.task(rc.task));
    } else {
      bus.publish(
        AgentEvent.task({
          id: taskId,
          contextId,
          status: { state: TaskState.TASK_STATE_SUBMITTED, message: undefined, timestamp: now() },
          artifacts: [],
          history: [rc.userMessage],
          metadata: undefined,
        }),
      );
    }

    const prompt = partsToText(rc.userMessage.parts).trim();
    if (!prompt) {
      status(TaskState.TASK_STATE_REJECTED, 'The message has no content (a text or data part was expected).');
      bus.finished();
      return;
    }

    let handle: AgentRunHandle;
    try {
      handle = await this.#ctx.services.agents.runAgent(u.agentId, {
        prompt,
        actingUserId: u.userId,
        idempotencyKey: `a2a:${taskId}:${rc.userMessage.messageId}`,
        context: {
          workspace: 'none',
          conversationKey: `a2a:${contextId}`,
          a2a: { taskId, contextId, messageId: rc.userMessage.messageId },
        },
      });
    } catch (err) {
      this.#ctx.log.warn({ err, agentId: u.agentId }, 'a2a: runAgent failed');
      status(TaskState.TASK_STATE_FAILED, `Could not start the agent: ${(err as Error).message}`);
      bus.finished();
      return;
    }
    this.#running.set(taskId, handle);
    status(TaskState.TASK_STATE_WORKING, undefined, { hiveRunId: handle.runId });
    void this.#ctx.db`UPDATE a2a_server_tasks SET run_id = ${handle.runId} WHERE id = ${taskId}`.catch(() => undefined);

    const off = handle.onEvent((ev) => {
      if (ev.type === 'approval_request') status(TaskState.TASK_STATE_WORKING, `Waiting for approval in Hive5: ${ev.title}`);
      else if (ev.type === 'status' && ev.status === 'waiting_for_runner') status(TaskState.TASK_STATE_WORKING, 'Waiting for the device the agent runs on.');
      else if (ev.type === 'message' && ev.text.trim()) status(TaskState.TASK_STATE_WORKING, ev.text);
    });
    try {
      const result = await handle.done;
      const state = finalState(result.status);
      if (state === TaskState.TASK_STATE_COMPLETED && result.result) {
        bus.publish(
          AgentEvent.artifactUpdate({
            taskId,
            contextId,
            artifact: { artifactId: `result-${handle.runId}`, name: 'Answer', description: '', parts: [textPart(result.result, 'text/markdown')], metadata: undefined, extensions: [] },
            append: false,
            lastChunk: true,
            metadata: undefined,
          }),
        );
      }
      const text =
        state === TaskState.TASK_STATE_COMPLETED
          ? (result.result ?? 'Gotowe.')
          : state === TaskState.TASK_STATE_CANCELED
            ? 'Anulowano.'
            : `The agent ended with an error: ${result.error ?? 'unknown error'}`;
      status(state, text, { hiveRunId: handle.runId });
    } finally {
      off();
      this.#running.delete(taskId);
      bus.finished();
    }
  };

  cancelTask = async (taskId: string, bus: ExecutionEventBus): Promise<void> => {
    const handle = this.#running.get(taskId);
    if (handle) {
      // execute() publishes the final CANCELED status once the run stops
      await handle.cancel('Cancelled by the A2A client');
      return;
    }
    const [row] = await this.#ctx.db<{ contextId: string }[]>`SELECT context_id FROM a2a_server_tasks WHERE id = ${taskId}`;
    bus.publish(
      AgentEvent.statusUpdate({
        taskId,
        contextId: row?.contextId ?? '',
        status: { state: TaskState.TASK_STATE_CANCELED, message: undefined, timestamp: new Date().toISOString() },
        metadata: undefined,
      }),
    );
    bus.finished();
  };

  cancelAll(reason: string): void {
    for (const h of this.#running.values()) void h.cancel(reason).catch(() => undefined);
  }
}

// exposure resolution & cards

export interface Published {
  org: { id: Id; name: string; slug: string };
  agent: Agent;
  exposure: repo.Exposure;
}

export function endpointPath(orgSlug: string, agentSlug: string): string {
  return `/a2a/${encodeURIComponent(orgSlug)}/${encodeURIComponent(agentSlug)}`;
}

export function endpointUrl(baseUrl: string, orgSlug: string, agentSlug: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${endpointPath(orgSlug, agentSlug)}`;
}

export function cardUrl(baseUrl: string, orgSlug: string, agentSlug: string): string {
  return `${endpointUrl(baseUrl, orgSlug, agentSlug)}/.well-known/agent-card.json`;
}

/** Skills advertised for an agent: exposure override, else the agent's skills (names from the marketplace). */
export async function advertisedSkills(ctx: ModuleContext, agent: Agent, override: AdvertisedSkill[] | null): Promise<AdvertisedSkill[]> {
  if (override && override.length) return override;
  const marketplace = ctx.services.optional('marketplace');
  const skills: AdvertisedSkill[] = [];
  for (const slug of agent.skills) {
    let name = humanize(slug);
    let description = '';
    let tags: string[] = [];
    if (marketplace) {
      const item = await marketplace.getInstalledItem({ orgId: agent.orgId, kind: 'skill', slug }).catch(() => null);
      const m = item?.manifest;
      if (m) {
        if (typeof m['name'] === 'string' && m['name']) name = m['name'];
        if (typeof m['description'] === 'string') description = m['description'];
        if (typeof m['category'] === 'string' && m['category']) tags = [m['category']];
      }
    }
    skills.push({ id: skillId(slug), name, description: description || `Skill "${name}" of the agent ${agent.name}`, tags });
  }
  if (!skills.length) {
    skills.push({
      id: skillId(agent.slug),
      name: agent.name,
      description:
        [agent.role, agent.description]
          .map((s) => s.trim())
          .filter(Boolean)
          .join(': ') || `Conversation with the agent ${agent.name}`,
      tags: agent.role ? [agent.role] : [],
    });
  }
  return skills;
}

export async function buildCardFor(ctx: ModuleContext, p: Published): Promise<AgentCard> {
  return buildAgentCard({
    agent: p.agent,
    org: p.org,
    baseUrl: ctx.config.baseUrl,
    endpointUrl: endpointUrl(ctx.config.baseUrl, p.org.slug, p.agent.slug),
    skills: await advertisedSkills(ctx, p.agent, p.exposure.skills),
  });
}

function isArchived(agent: Agent): boolean {
  return Boolean((agent as Agent & { archivedAt?: string | null }).archivedAt);
}

/** PLQ-640 (D86): the a2a module is on in the org (no modules service, e.g. a unit test: on). */
export async function a2aOn(ctx: Pick<ModuleContext, 'services'>, orgId: Id): Promise<boolean> {
  return (await ctx.services.optional('modules')?.isEnabled(orgId, 'a2a')) ?? true;
}

export async function resolvePublished(ctx: ModuleContext, orgSlug: string, agentSlug: string): Promise<Published | null> {
  const org = await repo.orgBySlug(ctx.db, orgSlug);
  if (!org) return null;
  // PLQ-640 (D86): while the a2a module is off in the org its agents are not published (plain 404,
  // a stranger does not learn that the org switched the module off)
  if (!(await a2aOn(ctx, org.id))) return null;
  const agents = ctx.services.optional('agents');
  if (!agents) return null;
  const agent = await agents.getAgentBySlug(org.id, agentSlug);
  if (!agent || isArchived(agent)) return null;
  const exposure = await repo.getExposure(ctx.db, agent.id);
  if (!exposure || !exposure.enabled) return null;
  return { org, agent, exposure };
}

// HTTP binding (Fastify): card + JSON-RPC (v1.0 and v0.3 over the same endpoint)

const PARSE_ERROR = Symbol('a2a-parse-error');
type ParsedBody = Record<string, unknown> | typeof PARSE_ERROR;

function rpcError(reply: FastifyReply, status: number, code: number, message: string, id: unknown = null) {
  return reply
    .code(status)
    .type('application/json')
    .send({ jsonrpc: '2.0', id: typeof id === 'string' || typeof id === 'number' ? id : null, error: { code, message } });
}

function isLegacyRequest(req: FastifyRequest): boolean {
  const v = req.headers[A2A_VERSION_HEADER.toLowerCase()];
  const version = Array.isArray(v) ? v[0] : v;
  return !version || version.trim() === '' || version.trim().startsWith('0.');
}

/** Bearer API token of an org member, or null (with the reason). */
async function authenticate(ctx: ModuleContext, req: FastifyRequest, orgId: Id): Promise<{ userId: Id; name: string } | { error: string; status: number }> {
  const header = req.headers.authorization;
  if (!header || !/^Bearer\s+\S+/i.test(header) || !req.user) {
    return { status: 401, error: 'A Hive5 API token is required: the header Authorization: Bearer <token> (Settings → API tokens)' };
  }
  if (req.user.client !== 'api') return { status: 401, error: 'Use a personal Hive5 API token (Settings → API tokens), not a session token' };
  const role = await ctx.auth.getOrgRole(req.user.id, orgId);
  if (!role) return { status: 403, error: 'The token owner is not a member of the organization of this agent' };
  return { userId: req.user.id, name: req.user.name };
}

export interface A2AServer {
  executor: HiveAgentExecutor;
  store: PgTaskStore;
}

export async function mountA2AServer(ctx: ModuleContext): Promise<A2AServer> {
  const store = new PgTaskStore(ctx);
  const executor = new HiveAgentExecutor(ctx);
  // buses are scoped by owner (userName = Hive5 user id) and live only while a task runs here
  const buses = new DefaultExecutionEventBusManager();
  const handlerFor = (card: AgentCard) => new DefaultRequestHandler(card, store, executor, buses);

  // Routes live on the root instance (outside /api/a2a), like /mcp of the knowledge module.
  // The default JSON parser handles `application/json`; v1.0 peers may send
  // `application/a2a+json`, which gets its own parser. Body errors become JSON-RPC errors.
  const scope = ctx.rootApp;
  if (!scope.hasContentTypeParser('application/a2a+json')) {
    scope.addContentTypeParser('application/a2a+json', { parseAs: 'string', bodyLimit: 4 * 1024 * 1024 }, (_req, body, done) => {
      try {
        done(null, JSON.parse(String(body)));
      } catch {
        done(null, PARSE_ERROR);
      }
    });
  }
  const rpcErrorHandler = (err: Error & { statusCode?: number; code?: string }, req: FastifyRequest, reply: FastifyReply) => {
    if (err.code?.startsWith('FST_ERR_CTP') || (err.statusCode === 400 && /JSON/i.test(err.message))) {
      return rpcError(
        reply,
        200,
        err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' ? -32005 : -32700,
        err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' ? 'Unsupported Content-Type; expected application/json.' : 'Invalid JSON payload.',
      );
    }
    if (err.statusCode === 413) return rpcError(reply, 413, -32600, 'Request too large.');
    ctx.log.error({ err, url: req.url }, 'a2a endpoint failed');
    return rpcError(reply, 500, -32603, 'Internal error');
  };

  const sendCard = async (req: FastifyRequest, reply: FastifyReply) => {
    const { orgSlug, agentSlug } = req.params as { orgSlug: string; agentSlug: string };
    const published = await resolvePublished(ctx, orgSlug, agentSlug);
    if (!published) return reply.code(404).send(apiErrorBody('not_found', 'Published agent not found'));
    if (!published.exposure.cardPublic) {
      const auth = await authenticate(ctx, req, published.org.id);
      if ('error' in auth) return reply.code(auth.status).header('www-authenticate', 'Bearer').send(apiErrorBody('unauthorized', auth.error));
    }
    const card = await buildCardFor(ctx, published);
    const body = isLegacyRequest(req) ? cardToLegacyJson(card) : cardToJson(card);
    return reply
      .header('vary', `${A2A_VERSION_HEADER}, Authorization`)
      .header('cache-control', published.exposure.cardPublic ? 'public, max-age=300' : 'private, no-cache')
      .type('application/json')
      .send(body);
  };
  scope.get('/a2a/:orgSlug/:agentSlug/.well-known/agent-card.json', sendCard);
  scope.get('/a2a/:orgSlug/:agentSlug/.well-known/agent.json', sendCard);

  scope.post('/a2a/:orgSlug/:agentSlug', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, bodyLimit: 4 * 1024 * 1024, errorHandler: rpcErrorHandler }, async (req, reply) => {
    const { orgSlug, agentSlug } = req.params as { orgSlug: string; agentSlug: string };
    const body = req.body as ParsedBody | undefined;
    const legacy = isLegacyRequest(req);
    const mapError = legacy ? LegacyJsonRpcTransportHandler.mapToLegacyJSONRPCError : JsonRpcTransportHandler.mapToJSONRPCError;
    if (body === undefined || body === PARSE_ERROR) return rpcError(reply, 200, -32700, 'Invalid JSON payload.');
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return rpcError(reply, 200, -32600, 'Invalid Request: expected a JSON-RPC object.');
    const rpcId = body['id'];

    const published = await resolvePublished(ctx, orgSlug, agentSlug);
    if (!published) return rpcError(reply, 404, -32601, 'Published agent not found', rpcId);
    const auth = await authenticate(ctx, req, published.org.id);
    if ('error' in auth) {
      reply.header('www-authenticate', 'Bearer realm="hive-a2a"');
      // Hive-specific codes in the JSON-RPC server range: -32040 unauthenticated, -32043 forbidden
      return rpcError(reply, auth.status, auth.status === 403 ? -32043 : -32040, auth.error, rpcId);
    }

    const card = await buildCardFor(ctx, published);
    const versionHeader = req.headers[A2A_VERSION_HEADER.toLowerCase()];
    const requestedVersion = (Array.isArray(versionHeader) ? versionHeader[0] : versionHeader) || (legacy ? LEGACY_PROTOCOL_VERSION : A2A_PROTOCOL_VERSION);
    const extHeader = req.headers[HTTP_EXTENSION_HEADER.toLowerCase()] ?? req.headers['x-a2a-extensions'];
    const context = new ServerCallContext({
      user: new HiveA2AUser({ userId: auth.userId, orgId: published.org.id, agentId: published.agent.id, displayName: auth.name }),
      requestedVersion,
      requestedExtensions: Extensions.parseServiceParameter(Array.isArray(extHeader) ? extHeader.join(',') : extHeader),
    });

    try {
      validateVersion(context.requestedVersion, card, 'JSONRPC');
      const handler = handlerFor(card);
      const transport = legacy ? new LegacyJsonRpcTransportHandler(handler) : new JsonRpcTransportHandler(handler);
      const result = await transport.handle(body, context);
      if (!isAsyncIterable(result)) return reply.code(200).type('application/json').send(result);

      // SSE: read the first event before committing to a stream so early errors stay JSON
      const iterator = result[Symbol.asyncIterator]();
      let first: IteratorResult<unknown>;
      try {
        first = await iterator.next();
      } catch (err) {
        return reply
          .code(200)
          .type('application/json')
          .send({ jsonrpc: '2.0', id: rpcId ?? null, error: mapError(err) });
      }
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, { ...SSE_HEADERS });
      let closed = false;
      res.on('close', () => {
        closed = true;
        // a client disconnect does not cancel the task (A2A §3.1.2); just stop streaming
        void iterator.return?.(undefined);
      });
      try {
        if (!first.done) res.write(formatSSEEvent(first.value));
        while (!closed) {
          const next = await iterator.next();
          if (next.done) break;
          res.write(formatSSEEvent(next.value));
        }
      } catch (err) {
        if (!closed) res.write(formatSSEErrorEvent({ jsonrpc: '2.0', id: rpcId ?? null, error: mapError(err) }));
      } finally {
        if (!res.writableEnded) res.end();
      }
      return reply;
    } catch (err) {
      const mapped = mapError(err);
      ctx.log.debug({ err, orgSlug, agentSlug }, 'a2a request failed');
      return reply
        .code(mapped.code === -32603 ? 500 : 200)
        .type('application/json')
        .send({ jsonrpc: '2.0', id: rpcId ?? null, error: mapped });
    }
  });

  return { executor, store };
}

function isAsyncIterable(v: unknown): v is AsyncGenerator<unknown, void, undefined> {
  return typeof v === 'object' && v !== null && typeof (v as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function';
}
