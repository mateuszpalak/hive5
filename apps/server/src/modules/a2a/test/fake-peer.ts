import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { AgentCard, Task, TaskState, formatSSEEvent, type Message } from '@a2a-js/sdk';
import { AgentEvent, DefaultRequestHandler, InMemoryTaskStore, JsonRpcTransportHandler, ServerCallContext, type AgentExecutor, type ExecutionEventBus, type RequestContext } from '@a2a-js/sdk/server';
import { LegacyJsonRpcTransportHandler } from '@a2a-js/sdk/compat/v0_3/server';
import { agentMessage, partsToText, textPart } from '../mapping.ts';

/**
 * In-process A2A peers for tests (no network): each exposes a `fetch` that serves the agent card
 * and the JSON-RPC endpoint.
 *
 * - `createSdkPeer` — a v1.0 agent built with @a2a-js/sdk (v0.3 accepted through the compat
 *   layer). Behaviour by message text: contains "wolno" → works until cancelled; contains
 *   "pytanie" → asks for input (input-required), the follow-up on the same task completes;
 *   anything else → `echo: <text>` artifact.
 * - `createLegacyPeer` — a hand-written v0.3-only agent (card at `/.well-known/agent.json`,
 *   `message/send` + `tasks/get` + `tasks/cancel`, no streaming): tasks complete after a few polls.
 */

export interface PeerLog {
  /** authorization header (or api-key header) of each JSON-RPC call */
  auth: (string | null)[];
  methods: string[];
  /** user texts received */
  texts: string[];
  cancelled: string[];
  versions: (string | null)[];
}

const newLog = (): PeerLog => ({ auth: [], methods: [], texts: [], cancelled: [], versions: [] });

function urlOf(input: Parameters<typeof fetch>[0]): URL {
  return new URL(input instanceof Request ? input.url : String(input));
}

export interface SdkPeerOptions {
  origin: string;
  /** required `Authorization: Bearer <token>` (else 401) */
  token?: string;
  /** api-key header alternative */
  apiKey?: { header: string; value: string };
  streaming?: boolean;
  name?: string;
}

export function createSdkPeer(opts: SdkPeerOptions) {
  const log = newLog();
  const endpoint = `${opts.origin}/a2a`;
  const card = AgentCard.fromJSON({
    name: opts.name ?? 'Echo Peer',
    description: 'Testowy agent A2A, który odpowiada echem',
    version: '2.1.0',
    supportedInterfaces: [
      { url: endpoint, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
      { url: endpoint, protocolBinding: 'JSONRPC', protocolVersion: '0.3' },
    ],
    provider: { organization: 'Peer Inc', url: opts.origin },
    capabilities: { streaming: opts.streaming ?? true, pushNotifications: false },
    securitySchemes: opts.token ? { bearer: { httpAuthSecurityScheme: { scheme: 'Bearer' } } } : {},
    securityRequirements: opts.token ? [{ schemes: { bearer: { list: [] } } }] : [],
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [{ id: 'echo', name: 'Echo', description: 'Powtarza wiadomość', tags: ['test'], examples: ['cześć'] }],
  });

  const slow = new Map<string, () => void>();
  const executor: AgentExecutor = {
    async execute(rc: RequestContext, bus: ExecutionEventBus) {
      const { taskId, contextId } = rc;
      const text = partsToText(rc.userMessage.parts);
      log.texts.push(text);
      const now = () => new Date().toISOString();
      const status = (state: TaskState, msg?: string) =>
        bus.publish(
          AgentEvent.statusUpdate({ taskId, contextId, status: { state, message: msg ? agentMessage({ text: msg, taskId, contextId }) : undefined, timestamp: now() }, metadata: undefined }),
        );
      bus.publish(
        AgentEvent.task(
          rc.task ?? { id: taskId, contextId, status: { state: TaskState.TASK_STATE_SUBMITTED, message: undefined, timestamp: now() }, artifacts: [], history: [rc.userMessage], metadata: undefined },
        ),
      );
      status(TaskState.TASK_STATE_WORKING, 'Pracuję…');
      if (text.includes('wolno')) {
        await new Promise<void>((resolve) => slow.set(taskId, resolve));
        status(TaskState.TASK_STATE_CANCELED, 'Przerwano');
        bus.finished();
        return;
      }
      if (text.includes('pytanie') && !rc.task) {
        status(TaskState.TASK_STATE_INPUT_REQUIRED, 'Podaj numer zamówienia');
        bus.finished();
        return;
      }
      bus.publish(
        AgentEvent.artifactUpdate({
          taskId,
          contextId,
          artifact: { artifactId: 'answer', name: 'Odpowiedź', description: '', parts: [textPart(`echo: ${text}`)], metadata: undefined, extensions: [] },
          append: false,
          lastChunk: true,
          metadata: undefined,
        }),
      );
      status(TaskState.TASK_STATE_COMPLETED);
      bus.finished();
    },
    async cancelTask(taskId: string) {
      log.cancelled.push(taskId);
      slow.get(taskId)?.();
      slow.delete(taskId);
    },
  };
  const handler = new DefaultRequestHandler(card, new InMemoryTaskStore(), executor);
  const v1 = new JsonRpcTransportHandler(handler);
  const legacy = new LegacyJsonRpcTransportHandler(handler);

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = urlOf(input);
    const headers = new Headers(init?.headers);
    const authHeader = opts.apiKey ? headers.get(opts.apiKey.header) : headers.get('authorization');
    const authorized = opts.token ? authHeader === `Bearer ${opts.token}` : opts.apiKey ? authHeader === opts.apiKey.value : true;
    if (url.pathname === '/.well-known/agent-card.json') {
      if (!authorized && !opts.token) return new Response('unauthorized', { status: 401 });
      return Response.json(AgentCard.toJSON(card));
    }
    if (url.pathname !== '/a2a' || init?.method !== 'POST') return new Response('not found', { status: 404 });
    log.auth.push(authHeader);
    if (!authorized) return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    const body = JSON.parse(String(init.body)) as { method: string };
    log.methods.push(body.method);
    const version = headers.get('A2A-Version');
    log.versions.push(version);
    const ctx = new ServerCallContext({ requestedVersion: version ?? '0.3' });
    const result = await (version && !version.startsWith('0.') ? v1 : legacy).handle(body, ctx);
    if (result && typeof (result as AsyncGenerator)[Symbol.asyncIterator] === 'function') {
      const encoder = new TextEncoder();
      const signal = init.signal;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          // like a real connection: aborting the request errors the body
          const onAbort = () => controller.error(signal?.reason ?? new DOMException('aborted', 'AbortError'));
          signal?.addEventListener('abort', onAbort, { once: true });
          try {
            for await (const ev of result as AsyncGenerator<unknown>) {
              if (signal?.aborted) return;
              controller.enqueue(encoder.encode(formatSSEEvent(ev)));
            }
            controller.close();
          } catch (err) {
            if (!signal?.aborted) controller.error(err);
          } finally {
            signal?.removeEventListener('abort', onAbort);
          }
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    }
    return Response.json(result);
  };

  return { fetch: fetchImpl, log, card, cardUrl: `${opts.origin}/.well-known/agent-card.json`, slowCount: () => slow.size };
}

/** Hand-written v0.3 peer (no SDK): card at the legacy path, polling-only. */
export function createLegacyPeer(opts: { origin: string; pollsUntilDone?: number }) {
  const log = newLog();
  const tasks = new Map<string, { id: string; contextId: string; polls: number; text: string; state: string }>();
  const card = {
    protocolVersion: '0.3.0',
    name: 'Legacy Peer',
    description: 'Agent w starej wersji protokołu',
    url: `${opts.origin}/rpc`,
    preferredTransport: 'JSONRPC',
    version: '0.9.0',
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [{ id: 'legacy', name: 'Legacy', description: 'Odpowiada po chwili', tags: ['old'] }],
  };
  const pollsUntilDone = opts.pollsUntilDone ?? 2;
  const wireTask = (t: { id: string; contextId: string; text: string; state: string }) => ({
    kind: 'task',
    id: t.id,
    contextId: t.contextId,
    status: {
      state: t.state,
      timestamp: new Date().toISOString(),
      ...(t.state === 'completed' ? { message: { kind: 'message', role: 'agent', messageId: randomUUID(), parts: [{ kind: 'text', text: `stara odpowiedź: ${t.text}` }] } } : {}),
    },
    artifacts: [],
  });

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = urlOf(input);
    if (url.pathname === '/.well-known/agent.json') return Response.json(card);
    if (url.pathname !== '/rpc' || init?.method !== 'POST') return new Response('not found', { status: 404 });
    const headers = new Headers(init.headers);
    log.versions.push(headers.get('A2A-Version'));
    const body = JSON.parse(String(init.body)) as { id: number | string; method: string; params: Record<string, unknown> };
    log.methods.push(body.method);
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id: body.id, result });
    switch (body.method) {
      case 'message/send': {
        const message = body.params['message'] as { parts: { kind: string; text?: string }[]; contextId?: string };
        const text = message.parts.map((p) => p.text ?? '').join('');
        log.texts.push(text);
        const t = { id: randomUUID(), contextId: message.contextId ?? randomUUID(), polls: 0, text, state: 'working' };
        tasks.set(t.id, t);
        return reply(wireTask(t));
      }
      case 'tasks/get': {
        const t = tasks.get(String(body.params['id']));
        if (!t) return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32001, message: 'Task not found' } });
        t.polls++;
        if (t.state === 'working' && t.polls >= pollsUntilDone) t.state = 'completed';
        return reply(wireTask(t));
      }
      case 'tasks/cancel': {
        const t = tasks.get(String(body.params['id']));
        if (!t) return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32001, message: 'Task not found' } });
        t.state = 'canceled';
        log.cancelled.push(t.id);
        return reply(wireTask(t));
      }
      default:
        return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
    }
  };
  return { fetch: fetchImpl, log, baseUrl: opts.origin };
}

/** `fetch` served by a Fastify app through `inject` (Hive5 talking to itself in tests). */
export function injectFetch(app: FastifyInstance): typeof fetch {
  return async (input, init) => {
    const url = urlOf(input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const res = await app.inject({
      method: (init?.method ?? 'GET') as 'GET',
      url: url.pathname + url.search,
      headers,
      ...(init?.body !== undefined && init.body !== null ? { payload: String(init.body) } : {}),
    });
    const out = new Headers();
    for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(', ') : String(v));
    return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers: out });
  };
}

/** Route requests by origin to different in-process fetches; anything else fails like a dead host. */
export function routeFetch(routes: Record<string, typeof fetch>): typeof fetch {
  return async (input, init) => {
    const url = urlOf(input);
    const target = routes[url.origin];
    if (!target) throw new TypeError(`fetch failed: connect ECONNREFUSED ${url.host}`);
    return target(input, init);
  };
}

export type { Message, Task };
