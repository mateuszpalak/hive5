import type { Artifact, Message, StreamResponse, Task } from '@a2a-js/sdk';
import type { Client } from '@a2a-js/sdk/client';
import {
  createRemoteAgentBodySchema,
  updateRemoteAgentBodySchema,
  type A2ATaskState,
  type CreateRemoteAgentBody,
  type Id,
  type JsonObject,
  type RemoteAgent,
  type RemoteAgentStatus,
  type RemoteAgentTask,
  type SendToRemoteAgentInput,
} from '@hive/contracts';
import type { z } from 'zod';
import { badRequest, conflict, forbidden, notFound, slugify, type ModuleContext } from '../../sdk.ts';
import { CardFetchError, cardToJson, fetchRemoteCard, normalizeCardUrl, summarizeCard } from './card.ts';
import { authHeaders, createRemoteClient, withHeaders } from './client.ts';
import { BlockedRequestError } from './net-guard.ts';
import { fromSdkState, isSettled, isTerminal, mergeArtifact, messageText, outputText, storeArtifact, userMessage } from './mapping.ts';
import * as repo from './repo.ts';
import type { SecretBox } from './secrets.ts';

export interface RemoteAgentsOptions {
  /** network access for cards and A2A calls (tests inject an in-process peer) */
  fetch: () => typeof fetch;
  box: SecretBox;
  /** give up waiting for a remote task after this long (default 30 min) */
  taskTimeoutMs?: number;
  /** polling interval bounds for non-streaming peers */
  pollMinMs?: number;
  pollMaxMs?: number;
}

type AuthInput = z.output<typeof createRemoteAgentBodySchema>['auth'];

/** Classify an SDK/transport error into a remote agent status. */
export function classifyError(err: unknown): { status: RemoteAgentStatus | null; message: string } {
  if (err instanceof CardFetchError) return { status: err.kind, message: err.message };
  if (err instanceof BlockedRequestError) return { status: 'unreachable', message: err.message };
  if (err instanceof Error && err.cause instanceof BlockedRequestError) return { status: 'unreachable', message: err.cause.message };
  const message = err instanceof Error ? err.message : String(err);
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|authentication/i.test(message)) return { status: 'auth_failed', message: `Zdalny agent odrzucił uwierzytelnienie: ${message}` };
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|socket|network/i.test(message)) return { status: 'unreachable', message: `Zdalny agent jest nieosiągalny: ${message}` };
  return { status: null, message };
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

/** Accumulates the remote task state from send results, stream events and polls. */
class TaskTracker {
  state: A2ATaskState = 'submitted';
  taskId: string | null;
  contextId: string | null;
  statusText = '';
  readonly artifacts = new Map<string, Artifact>();
  /** a direct Message reply (no task) */
  direct = false;

  constructor(taskId: string | null, contextId: string | null) {
    this.taskId = taskId;
    this.contextId = contextId;
  }

  applyTask(task: Task): void {
    this.taskId = task.id || this.taskId;
    this.contextId = task.contextId || this.contextId;
    if (task.status) {
      this.state = fromSdkState(task.status.state);
      const text = messageText(task.status.message);
      if (text) this.statusText = text;
    }
    if (task.artifacts.length) {
      this.artifacts.clear();
      for (const a of task.artifacts) this.artifacts.set(a.artifactId, a);
    }
  }

  applyMessage(message: Message): void {
    this.direct = true;
    this.state = 'completed';
    this.statusText = messageText(message);
    this.contextId = message.contextId || this.contextId;
    if (message.taskId) this.taskId = message.taskId;
  }

  applyEvent(ev: StreamResponse): void {
    const p = ev.payload;
    if (!p) return;
    switch (p.$case) {
      case 'task':
        this.applyTask(p.value);
        break;
      case 'message':
        this.applyMessage(p.value);
        break;
      case 'statusUpdate': {
        this.taskId = p.value.taskId || this.taskId;
        this.contextId = p.value.contextId || this.contextId;
        if (p.value.status) {
          this.state = fromSdkState(p.value.status.state);
          const text = messageText(p.value.status.message);
          if (text) this.statusText = text;
        }
        break;
      }
      case 'artifactUpdate':
        if (p.value.artifact) mergeArtifact(this.artifacts, p.value.artifact, p.value.append);
        break;
    }
  }

  stored(): RemoteAgentTask['artifacts'] {
    return [...this.artifacts.values()].map(storeArtifact);
  }

  output(): string {
    return outputText(this.stored(), this.statusText);
  }
}

export function createRemoteAgents(ctx: ModuleContext, opts: RemoteAgentsOptions) {
  const running = new Map<Id, AbortController>();
  const timeoutMs = opts.taskTimeoutMs ?? 30 * 60_000;
  const pollMin = opts.pollMinMs ?? 1000;
  const pollMax = opts.pollMaxMs ?? 10_000;

  const emitAgent = async (agent: repo.StoredRemoteAgent, change: 'created' | 'updated' | 'deleted') => {
    await ctx.bus.emit('a2a.remote_agent.changed', { remoteAgent: repo.toPublic(agent), change }, { audience: { org: agent.orgId } });
  };
  const emitTask = async (task: RemoteAgentTask) => {
    await ctx.bus.emit('a2a.task.updated', { task }, { audience: { users: [task.actingUserId] } });
  };

  const storeAuth = (input: AuthInput, previous?: repo.StoredAuth): repo.StoredAuth => {
    switch (input.kind) {
      case 'none':
        return { kind: 'none' };
      case 'bearer': {
        const secret = input.token ? opts.box.encrypt(input.token) : previous?.kind === 'bearer' ? previous.secret : undefined;
        return secret ? { kind: 'bearer', secret } : { kind: 'bearer' };
      }
      case 'api_key': {
        const secret = input.key ? opts.box.encrypt(input.key) : previous?.kind === 'api_key' ? previous.secret : undefined;
        return secret ? { kind: 'api_key', headerName: input.headerName, secret } : { kind: 'api_key', headerName: input.headerName };
      }
    }
  };

  /**
   * Authenticated fetch for a remote agent. `probe.authStatus` records a 401/403 answer: the SDK
   * turns non-JSON-RPC HTTP errors into generic errors, so the status is kept on the side.
   */
  const fetchFor = (auth: repo.StoredAuth, cardUrl: string, probe?: { authStatus: number | null }): typeof fetch => {
    let headers: Record<string, string>;
    try {
      headers = authHeaders(auth, opts.box);
    } catch {
      throw badRequest('Nie można odczytać zapisanego sekretu zdalnego agenta — wprowadź go ponownie');
    }
    // credentials go only to the origin of the card URL the admin registered
    const origin = new URL(cardUrl).origin;
    const base = opts.fetch();
    const withAuth = withHeaders(base, headers);
    const plain = withHeaders(base, {});
    const authed: typeof fetch = (input, init) => (new URL(input instanceof Request ? input.url : String(input)).origin === origin ? withAuth : plain)(input, init);
    if (!probe) return authed;
    return async (input, init) => {
      const res = await authed(input, init);
      if (res.status === 401 || res.status === 403) probe.authStatus = res.status;
      return res;
    };
  };

  const uniqueSlug = async (orgId: Id, base: string): Promise<string> => {
    const root = (slugify(base) || 'agent').slice(0, 56);
    let slug = root;
    for (let i = 2; await repo.slugTaken(ctx.db, orgId, slug); i++) slug = `${root}-${i}`;
    return slug;
  };

  const assertAdmin = (userId: Id, orgId: Id) => ctx.auth.assertOrgRole(userId, orgId, 'admin');

  const api = {
    async list(orgId: Id): Promise<RemoteAgent[]> {
      return (await repo.listRemoteAgents(ctx.db, orgId)).map(repo.toPublic);
    },

    async get(id: Id): Promise<repo.StoredRemoteAgent | null> {
      return repo.getRemoteAgent(ctx.db, id);
    },

    /** Fetch the card (validates URL + credentials) and register the agent. Org admins only. */
    async create(orgId: Id, actingUserId: Id, rawBody: CreateRemoteAgentBody): Promise<RemoteAgent> {
      await assertAdmin(actingUserId, orgId);
      const body = createRemoteAgentBodySchema.parse(rawBody);
      let cardUrl: string;
      try {
        cardUrl = normalizeCardUrl(body.cardUrl);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      const auth = storeAuth(body.auth);
      let fetched;
      try {
        fetched = await fetchRemoteCard(cardUrl, fetchFor(auth, cardUrl), AbortSignal.timeout(15_000));
      } catch (err) {
        throw badRequest(classifyError(err).message);
      }
      const summary = summarizeCard(fetched.card);
      let slug: string;
      if (body.slug) {
        if (await repo.slugTaken(ctx.db, orgId, body.slug)) throw conflict(`Zdalny agent @${body.slug} już istnieje`);
        slug = body.slug;
      } else slug = await uniqueSlug(orgId, body.name ?? summary.name);
      const agent = await repo.insertRemoteAgent(ctx.db, {
        orgId,
        slug,
        name: body.name ?? summary.name,
        cardUrl: fetched.url,
        card: summary,
        cardRaw: cardToJson(fetched.card) as JsonObject,
        auth,
        createdBy: actingUserId,
      });
      await emitAgent(agent, 'created');
      await ctx.audit({ orgId, actor: { kind: 'user', id: actingUserId }, action: 'a2a.remote_agent.created', target: agent.id, data: { name: agent.name, cardUrl: agent.cardUrl } });
      return repo.toPublic(agent);
    },

    async update(id: Id, actingUserId: Id, rawBody: unknown): Promise<RemoteAgent> {
      const existing = await repo.getRemoteAgent(ctx.db, id);
      if (!existing) throw notFound('Nie znaleziono zdalnego agenta');
      await assertAdmin(actingUserId, existing.orgId);
      const body = updateRemoteAgentBodySchema.parse(rawBody);
      const patch: repo.RemoteAgentPatch = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.enabled !== undefined) patch.enabled = body.enabled;
      if (body.auth) patch.auth = storeAuth(body.auth, existing.storedAuth);
      const updated = await repo.updateRemoteAgent(ctx.db, id, patch);
      if (!updated) throw notFound('Nie znaleziono zdalnego agenta');
      await emitAgent(updated, 'updated');
      await ctx.audit({ orgId: updated.orgId, actor: { kind: 'user', id: actingUserId }, action: 'a2a.remote_agent.updated', target: id, data: { fields: Object.keys(body) } });
      // new credentials → check them right away
      return body.auth ? api.refresh(id, actingUserId) : repo.toPublic(updated);
    },

    async remove(id: Id, actingUserId: Id): Promise<void> {
      const existing = await repo.getRemoteAgent(ctx.db, id);
      if (!existing) throw notFound('Nie znaleziono zdalnego agenta');
      await assertAdmin(actingUserId, existing.orgId);
      for (const [taskId, ctl] of running) {
        const t = await repo.getRemoteTask(ctx.db, taskId);
        if (t?.remoteAgentId === id) ctl.abort(new Error('Usunięto zdalnego agenta'));
      }
      await repo.deleteRemoteAgent(ctx.db, id);
      await emitAgent(existing, 'deleted');
      await ctx.audit({ orgId: existing.orgId, actor: { kind: 'user', id: actingUserId }, action: 'a2a.remote_agent.deleted', target: id, data: { name: existing.name } });
    },

    /** Re-fetch the card; stores the new card or the failure status. Any org member may check. */
    async refresh(id: Id, actingUserId: Id): Promise<RemoteAgent> {
      const existing = await repo.getRemoteAgent(ctx.db, id);
      if (!existing) throw notFound('Nie znaleziono zdalnego agenta');
      await ctx.auth.assertOrgRole(actingUserId, existing.orgId);
      let updated: repo.StoredRemoteAgent | null;
      try {
        const fetched = await fetchRemoteCard(existing.cardUrl, fetchFor(existing.storedAuth, existing.cardUrl), AbortSignal.timeout(15_000));
        updated = await repo.updateRemoteAgent(ctx.db, id, {
          card: summarizeCard(fetched.card),
          cardRaw: cardToJson(fetched.card) as JsonObject,
          cardUrl: fetched.url,
          status: 'ok',
          statusMessage: null,
          checked: true,
        });
      } catch (err) {
        const { status, message } = classifyError(err);
        updated = await repo.updateRemoteAgent(ctx.db, id, { status: status ?? 'unreachable', statusMessage: message, checked: true });
      }
      if (!updated) throw notFound('Nie znaleziono zdalnego agenta');
      await emitAgent(updated, 'updated');
      return repo.toPublic(updated);
    },

    async send(input: SendToRemoteAgentInput): Promise<RemoteAgentTask> {
      const agent = await repo.getRemoteAgent(ctx.db, input.remoteAgentId);
      if (!agent) throw notFound('Nie znaleziono zdalnego agenta');
      await ctx.auth.assertOrgRole(input.actingUserId, agent.orgId);
      if (!agent.enabled) throw badRequest(`Zdalny agent „${agent.name}” jest wyłączony`);
      if (!agent.cardRaw) throw badRequest(`Zdalny agent „${agent.name}” nie ma pobranej karty — odśwież go w ustawieniach`);
      const text = input.text.trim();
      if (!text) throw badRequest('Pusta wiadomość');

      let row = await repo.insertRemoteTask(ctx.db, {
        remoteAgentId: agent.id,
        orgId: agent.orgId,
        actingUserId: input.actingUserId,
        input: text,
        contextId: input.contextId ?? null,
        taskId: input.taskId ?? null,
        context: input.context ?? {},
      });
      await emitTask(row);

      const controller = new AbortController();
      const onOuterAbort = () => controller.abort(input.signal?.reason ?? new Error('Anulowano'));
      if (input.signal?.aborted) onOuterAbort();
      input.signal?.addEventListener('abort', onOuterAbort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error('Przekroczono czas oczekiwania na zdalnego agenta')), timeoutMs);
      running.set(row.id, controller);
      const signal = controller.signal;

      const tracker = new TaskTracker(input.taskId ?? null, input.contextId ?? null);
      let lastPersist = 0;
      let lastState: A2ATaskState = row.state;
      const persist = async (force = false) => {
        const now = Date.now();
        if (!force && tracker.state === lastState && now - lastPersist < 500) return;
        lastPersist = now;
        lastState = tracker.state;
        row = await repo.updateRemoteTask(ctx.db, row.id, {
          state: tracker.state,
          taskId: tracker.taskId,
          contextId: tracker.contextId,
          artifacts: tracker.stored(),
          output: tracker.output() || null,
        });
        await emitTask(row);
      };
      const update = (text?: string) => {
        try {
          input.onUpdate?.({ state: tracker.state, ...(text ? { text } : {}) });
        } catch (err) {
          ctx.log.warn({ err }, 'a2a onUpdate listener failed');
        }
      };

      let client: Client | null = null;
      const probe: { authStatus: number | null } = { authStatus: null };
      try {
        client = await createRemoteClient(agent.cardRaw, fetchFor(agent.storedAuth, agent.cardUrl, probe));
        const request = {
          tenant: '',
          message: userMessage({
            text,
            contextId: input.contextId ?? null,
            taskId: input.taskId ?? null,
            metadata: { hive: { orgId: agent.orgId, remoteTaskId: row.id } },
          }),
          configuration: {
            acceptedOutputModes: ['text/plain', 'text/markdown', 'application/json'],
            taskPushNotificationConfig: undefined,
            historyLength: 0,
            returnImmediately: false,
          },
          metadata: undefined,
        };
        if (agent.card?.capabilities.streaming) {
          for await (const ev of client.sendMessageStream(request, { signal })) {
            tracker.applyEvent(ev);
            const p = ev.payload;
            update(p?.$case === 'statusUpdate' ? messageText(p.value.status?.message) : p?.$case === 'message' ? messageText(p.value) : undefined);
            await persist();
            // the opening `task` event of a follow-up still carries the previous (input-required)
            // state, so only status updates / messages end the stream early
            if (p?.$case !== 'task' && isSettled(tracker.state)) break;
          }
        } else {
          const result = await client.sendMessage(request, { signal });
          if ('role' in result) tracker.applyMessage(result);
          else tracker.applyTask(result);
          update(tracker.statusText);
          await persist();
        }
        // non-streaming peers (or a stream that ended early): poll until the task settles
        let wait = pollMin;
        while (!tracker.direct && !isSettled(tracker.state) && tracker.taskId) {
          await sleep(wait, signal);
          wait = Math.min(pollMax, Math.round(wait * 1.5));
          tracker.applyTask(await client.getTask({ tenant: '', id: tracker.taskId, historyLength: 0 }, { signal }));
          update(tracker.statusText);
          await persist();
        }
        if (!isSettled(tracker.state)) tracker.state = tracker.direct ? 'completed' : 'unknown';
        row = await repo.updateRemoteTask(ctx.db, row.id, {
          state: tracker.state,
          taskId: tracker.taskId,
          contextId: tracker.contextId,
          artifacts: tracker.stored(),
          output: tracker.output() || null,
          error: tracker.state === 'failed' || tracker.state === 'rejected' ? tracker.statusText || 'Zdalny agent zakończył zadanie błędem' : null,
        });
        if (agent.status !== 'ok') await repo.updateRemoteAgent(ctx.db, agent.id, { status: 'ok', statusMessage: null, checked: true });
      } catch (err) {
        if (signal.aborted) {
          const reason = signal.reason instanceof Error ? signal.reason.message : 'Anulowano';
          if (client && tracker.taskId && !isTerminal(tracker.state)) {
            await client.cancelTask({ tenant: '', id: tracker.taskId, metadata: undefined }, { signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
          }
          row = await repo.updateRemoteTask(ctx.db, row.id, {
            state: 'canceled',
            taskId: tracker.taskId,
            contextId: tracker.contextId,
            artifacts: tracker.stored(),
            output: tracker.output() || null,
            error: reason,
          });
        } else {
          const classified = classifyError(err);
          const { status, message } = probe.authStatus
            ? { status: 'auth_failed' as const, message: `Zdalny agent odrzucił uwierzytelnienie (HTTP ${probe.authStatus}) — sprawdź token w ustawieniach` }
            : classified;
          ctx.log.warn({ err, remoteAgentId: agent.id }, 'a2a remote call failed');
          if (status) await repo.updateRemoteAgent(ctx.db, agent.id, { status, statusMessage: message, checked: true });
          row = await repo.updateRemoteTask(ctx.db, row.id, {
            state: 'failed',
            taskId: tracker.taskId,
            contextId: tracker.contextId,
            artifacts: tracker.stored(),
            output: tracker.output() || null,
            error: message,
          });
        }
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onOuterAbort);
        running.delete(row.id);
      }
      await emitTask(row);
      update(row.output ?? undefined);
      return row;
    },

    /** Cancel a running remote task (acting user or org admin). */
    async cancel(taskId: Id, actingUserId: Id): Promise<RemoteAgentTask> {
      const task = await repo.getRemoteTask(ctx.db, taskId);
      if (!task) throw notFound('Nie znaleziono zadania zdalnego agenta');
      if (task.actingUserId !== actingUserId) {
        const role = await ctx.auth.getOrgRole(actingUserId, task.orgId);
        if (role !== 'admin' && role !== 'owner') throw forbidden('Możesz anulować tylko własne zadania');
      }
      const ctl = running.get(taskId);
      if (ctl) {
        ctl.abort(new Error('Anulowano'));
        // wait for send() to record the cancellation
        for (let i = 0; i < 100 && running.has(taskId); i++) await new Promise((r) => setTimeout(r, 20));
        return (await repo.getRemoteTask(ctx.db, taskId)) ?? task;
      }
      if (isTerminal(task.state)) return task;
      // not running in this process (e.g. input-required, or after a restart): ask the peer
      const agent = await repo.getRemoteAgent(ctx.db, task.remoteAgentId);
      if (agent?.cardRaw && task.taskId) {
        try {
          const client = await createRemoteClient(agent.cardRaw, fetchFor(agent.storedAuth, agent.cardUrl));
          await client.cancelTask({ tenant: '', id: task.taskId, metadata: undefined }, { signal: AbortSignal.timeout(10_000) });
        } catch (err) {
          ctx.log.info({ err, taskId }, 'a2a remote cancel failed');
        }
      }
      const updated = await repo.updateRemoteTask(ctx.db, taskId, { state: 'canceled', error: 'Anulowano' });
      await emitTask(updated);
      return updated;
    },

    listTasks: (remoteAgentId: Id, actingUserId?: Id, limit?: number) => repo.listRemoteTasks(ctx.db, { remoteAgentId, ...(actingUserId ? { actingUserId } : {}), ...(limit ? { limit } : {}) }),

    abortAll(reason: string) {
      for (const ctl of running.values()) ctl.abort(new Error(reason));
    },

    runningCount: () => running.size,
  };
  return api;
}

export type RemoteAgents = ReturnType<typeof createRemoteAgents>;
