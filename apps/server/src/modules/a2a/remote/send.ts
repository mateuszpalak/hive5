import type { Client } from '@a2a-js/sdk/client';
import type { A2ATaskState, Id, RemoteAgentTask, SendToRemoteAgentInput } from '@hive/contracts';
import { badRequest, notFound, sm } from '../../../sdk.ts';
import { createRemoteClient } from '../client.ts';
import { isSettled, isTerminal, messageText, userMessage } from '../mapping.ts';
import * as repo from '../repo.ts';
import type { RemoteDeps } from './deps.ts';
import { classifyError, sleep, TaskTracker } from './tracker.ts';

type SendRequest = Parameters<Client['sendMessage']>[0];

type Progress = { update(text?: string): void; persist(force?: boolean): Promise<void> };

function sendRequest(agent: repo.StoredRemoteAgent, text: string, input: SendToRemoteAgentInput, remoteTaskId: Id): SendRequest {
  return {
    tenant: '',
    message: userMessage({
      text,
      contextId: input.contextId ?? null,
      taskId: input.taskId ?? null,
      metadata: { hive: { orgId: agent.orgId, remoteTaskId } },
    }),
    configuration: {
      acceptedOutputModes: ['text/plain', 'text/markdown', 'application/json'],
      taskPushNotificationConfig: undefined,
      historyLength: 0,
      returnImmediately: false,
    },
    metadata: undefined,
  };
}

async function exchange(
  client: Client,
  request: SendRequest,
  streaming: boolean,
  tracker: TaskTracker,
  signal: AbortSignal,
  { update, persist }: Progress,
  poll: { pollMin: number; pollMax: number },
): Promise<void> {
  if (streaming) {
    for await (const ev of client.sendMessageStream(request, { signal })) {
      tracker.applyEvent(ev);
      const p = ev.payload;
      update(p?.$case === 'statusUpdate' ? messageText(p.value.status?.message) : p?.$case === 'message' ? messageText(p.value) : undefined);
      await persist();
      if (p?.$case !== 'task' && isSettled(tracker.state)) break;
    }
  } else {
    const result = await client.sendMessage(request, { signal });
    if ('role' in result) tracker.applyMessage(result);
    else tracker.applyTask(result);
    update(tracker.statusText);
    await persist();
  }
  let wait = poll.pollMin;
  while (!tracker.direct && !isSettled(tracker.state) && tracker.taskId) {
    await sleep(wait, signal);
    wait = Math.min(poll.pollMax, Math.round(wait * 1.5));
    tracker.applyTask(await client.getTask({ tenant: '', id: tracker.taskId, historyLength: 0 }, { signal }));
    update(tracker.statusText);
    await persist();
  }
}

export function createRemoteSend(deps: Pick<RemoteDeps, 'ctx' | 'running' | 'timeoutMs' | 'pollMin' | 'pollMax' | 'emitTask' | 'fetchFor'>) {
  const { ctx, running, timeoutMs, pollMin, pollMax, emitTask, fetchFor } = deps;

  async function settleFailure(
    err: unknown,
    row: RemoteAgentTask,
    agent: repo.StoredRemoteAgent,
    tracker: TaskTracker,
    signal: AbortSignal,
    client: Client | null,
    probe: { authStatus: number | null },
  ): Promise<RemoteAgentTask> {
    if (signal.aborted) {
      const reason = signal.reason instanceof Error ? signal.reason.message : 'Anulowano';
      if (client && tracker.taskId && !isTerminal(tracker.state)) {
        await client.cancelTask({ tenant: '', id: tracker.taskId, metadata: undefined }, { signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
      }
      return repo.updateRemoteTask(ctx.db, row.id, {
        state: 'canceled',
        taskId: tracker.taskId,
        contextId: tracker.contextId,
        artifacts: tracker.stored(),
        output: tracker.output() || null,
        error: reason,
      });
    }
    const classified = classifyError(err);
    const { status, message } = probe.authStatus
      ? { status: 'auth_failed' as const, message: `The remote agent refused the authentication (HTTP ${probe.authStatus}); check the token in the settings` }
      : classified;
    ctx.log.warn({ err, remoteAgentId: agent.id }, 'a2a remote call failed');
    if (status) await repo.updateRemoteAgent(ctx.db, agent.id, { status, statusMessage: message, checked: true });
    return repo.updateRemoteTask(ctx.db, row.id, {
      state: 'failed',
      taskId: tracker.taskId,
      contextId: tracker.contextId,
      artifacts: tracker.stored(),
      output: tracker.output() || null,
      error: message,
    });
  }

  async function send(input: SendToRemoteAgentInput): Promise<RemoteAgentTask> {
    const agent = await repo.getRemoteAgent(ctx.db, input.remoteAgentId);
    if (!agent) throw notFound(sm('remoteAgentNotFound'));
    await ctx.auth.assertOrgRole(input.actingUserId, agent.orgId);
    if (!agent.enabled) throw badRequest(sm('remoteAgentTurnedOff', { name: agent.name }));
    if (!agent.cardRaw) throw badRequest(sm('remoteAgentNoFetchedCardRefresh', { name: agent.name }));
    const text = input.text.trim();
    if (!text) throw badRequest(sm('emptyMessage'));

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
    const timer = setTimeout(() => controller.abort(new Error('Waiting for the remote agent timed out')), timeoutMs);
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
      const request = sendRequest(agent, text, input, row.id);
      await exchange(client, request, Boolean(agent.card?.capabilities.streaming), tracker, signal, { update, persist }, { pollMin, pollMax });
      if (!isSettled(tracker.state)) tracker.state = tracker.direct ? 'completed' : 'unknown';
      row = await repo.updateRemoteTask(ctx.db, row.id, {
        state: tracker.state,
        taskId: tracker.taskId,
        contextId: tracker.contextId,
        artifacts: tracker.stored(),
        output: tracker.output() || null,
        error: tracker.state === 'failed' || tracker.state === 'rejected' ? tracker.statusText || 'The remote agent ended the task with an error' : null,
      });
      if (agent.status !== 'ok') await repo.updateRemoteAgent(ctx.db, agent.id, { status: 'ok', statusMessage: null, checked: true });
    } catch (err) {
      row = await settleFailure(err, row, agent, tracker, signal, client, probe);
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onOuterAbort);
      running.delete(row.id);
    }
    await emitTask(row);
    update(row.output ?? undefined);
    return row;
  }

  return { send };
}
