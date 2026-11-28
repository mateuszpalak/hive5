import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Agent, AgentRunEvent, AgentRunHandle, AgentRunResult, AgentsService, Message, RunAgentOptions } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { chainIdOf } from './agent-runner.ts';
import type { ChannelSummary } from './types.ts';

/** F12: the chat asks the agents module before agent-triggered runs, and restarts them on „Kontynuuj”. */

let t: TestApp;
let ala: { token: string; id: string };
let orgId: string;

const PING = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const PONG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const runs: { agentId: string; options: RunAgentOptions }[] = [];
const checks: {
  chainId: string;
  triggerMessageId: string;
  agentIds: string[];
  payerId: string;
}[] = [];
/** how many agent-triggered runs the fake brake allows */
let allowance = 2;

function agentRow(id: string, slug: string, name: string): Agent {
  return {
    id,
    orgId,
    slug,
    name,
    avatar: '🤖',
    role: '',
    description: '',
    persona: '',
    instructions: '',
    model: 'sonnet',
    provider: 'claude',
    skills: [],
    apps: [],
    permissions: 'read_only',
    knowledgeScope: { kind: 'org' },
    authorId: null,
    version: '1.0.0',
    source: 'custom',
    status: 'idle',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as Agent;
}

function handle(agentId: string, text: string): AgentRunHandle {
  let resolve!: (r: AgentRunResult) => void;
  const done = new Promise<AgentRunResult>((r) => (resolve = r));
  const runId = crypto.randomUUID();
  const listeners = new Set<(e: AgentRunEvent) => void>();
  setTimeout(() => {
    for (const l of listeners) l({ type: 'message', text });
    resolve({ runId, status: 'succeeded', result: text, error: null });
  }, 5);
  return {
    runId,
    agentId,
    events: (async function* () {})(),
    onEvent: (l) => (listeners.add(l), () => listeners.delete(l)),
    done,
    cancel: async () => {},
  };
}

/** a run that streams some text and then waits (paused near the limit) */
let pausedRunId = '';
let endPaused: (r: AgentRunResult) => void = () => {};
function pausedHandle(agentId: string): AgentRunHandle {
  const runId = (pausedRunId = crypto.randomUUID());
  const done = new Promise<AgentRunResult>((r) => (endPaused = r));
  return {
    runId,
    agentId,
    events: (async function* () {})(),
    // the text streams once the chat listens (never lost to a slow start)
    onEvent: (l) => {
      setTimeout(() => l({ type: 'text_delta', text: 'Przejrzałem połowę modułów' }), 5);
      return () => {};
    },
    done,
    cancel: async () => {},
  };
}

const api = async <T = any>(method: string, url: string, token: string, payload?: unknown) => {
  const res = await t.app.inject({
    method: method as 'GET',
    url: `/api/chat${url}`,
    headers: t.bearer(token),
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : undefined) as T,
  };
};

async function settle(): Promise<void> {
  // the chain runs through several bus hops (reply → handleMessage → runTurn …)
  for (let i = 0; i < 20; i++) {
    await t.bus.idle();
    await new Promise((r) => setTimeout(r, 20));
  }
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@chain.test', 'Ala');
  ala = { token: a.token, id: a.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  const agents = [agentRow(PING, 'ping', 'Ping'), agentRow(PONG, 'pong', 'Pong')];
  const service: Partial<AgentsService> = {
    getAgent: async (id) => agents.find((x) => x.id === id) ?? null,
    listAgents: async () => agents,
    getAgentBySlug: async (_o, slug) => agents.find((x) => x.slug === slug) ?? null,
    // Ping and Pong keep calling each other
    runAgent: async (agentId, options) => {
      if (String(options.prompt).includes('długa praca')) return pausedHandle(agentId);
      runs.push({ agentId, options });
      return handle(agentId, agentId === PING ? 'Pytam @pong' : 'Odpowiadam @ping');
    },
    checkChain: async (input) => {
      checks.push(input);
      const agentRuns = runs.filter((r) => r.options.context?.['chainId'] === input.chainId).length - 1;
      return { allowed: agentRuns + input.agentIds.length <= allowance };
    },
  };
  t.services.provide('agents', service as AgentsService);
});

afterAll(() => t.close());

describe('a reply of a paused run (F7)', () => {
  it('shows the pause instead of „Pisze odpowiedź…” and keeps the text streamed so far', async () => {
    const ch = (
      await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, {
        name: 'pauza',
      })
    ).body.channel;
    const started = t.bus.waitFor('chat.agent.activity', (p) => p.channelId === ch.id && Boolean(p.runId));
    const streamed = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.text.length > 0);
    await api('POST', `/channels/${ch.id}/messages`, ala.token, {
      body: '@ping długa praca',
    });
    await Promise.all([started, streamed]);
    try {
      const pause = {
        id: crypto.randomUUID(),
        runId: pausedRunId,
        status: 'pending',
        chat: {
          channelId: ch.id,
          threadId: null,
          triggerMessageId: null,
          conversationId: null,
        },
      };
      const updated = t.bus.waitFor('chat.message.updated', (p) => p.message.metadata['runId'] === pausedRunId);
      await t.bus.emit('agent.limit_pause.changed', { pause } as never);
      const { message } = await updated;
      expect(message.metadata).toMatchObject({
        streaming: true,
        limitPaused: true,
      });
      expect(message.body).toBe('Przejrzałem połowę modułów');
      const resumed = t.bus.waitFor('chat.message.updated', (p) => p.message.metadata['runId'] === pausedRunId);
      await t.bus.emit('agent.limit_pause.changed', {
        pause: { ...pause, status: 'continued' },
      } as never);
      expect((await resumed).message.metadata['limitPaused']).toBe(false);
    } finally {
      endPaused({
        runId: pausedRunId,
        status: 'succeeded',
        result: 'Gotowe',
        error: null,
      });
      await settle();
    }
  });
});

describe('agent ↔ agent chain brake in the chat', () => {
  it('a chain belongs to the human message it started from', () => {
    expect(
      chainIdOf({
        id: 'm1',
        author: { kind: 'user', id: 'u' },
        metadata: {},
      } as unknown as Message),
    ).toBe('m1');
    expect(
      chainIdOf({
        id: 'm2',
        author: { kind: 'agent', id: 'a' },
        metadata: { chainId: 'm1' },
      } as unknown as Message),
    ).toBe('m1');
    expect(
      chainIdOf({
        id: 'm3',
        author: { kind: 'agent', id: 'a' },
        metadata: {},
      } as unknown as Message),
    ).toBeNull();
  });

  it('stops agent-triggered runs when the brake says so and starts them on agent.chain.continued', async () => {
    const ch = (
      await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, {
        name: 'ping-pong',
      })
    ).body.channel;
    const human = (await api<{ message: Message }>('POST', `/channels/${ch.id}/messages`, ala.token, { body: '@ping zacznij' })).body.message;
    await settle();
    // the human-triggered run + 2 agent-triggered runs, then the brake
    expect(runs.map((r) => r.agentId)).toEqual([PING, PONG, PING]);
    expect(runs.every((r) => r.options.context?.['chainId'] === human.id)).toBe(true);
    const last = checks.at(-1)!;
    expect(last).toMatchObject({
      chainId: human.id,
      payerId: ala.id,
      agentIds: [PONG],
    });

    // the braked reply carries the chain; „Kontynuuj (+N)” restarts exactly the waiting run
    const trigger = (await api<{ messages: Message[] }>('GET', `/channels/${ch.id}/messages`, ala.token)).body.messages.find((m) => m.id === last.triggerMessageId)!;
    expect(trigger.metadata['chainId']).toBe(human.id);
    allowance = 3;
    await t.bus.emit('agent.chain.continued', {
      brakeId: crypto.randomUUID(),
      orgId,
      channelId: ch.id,
      triggerMessageId: last.triggerMessageId,
      agentIds: [PONG],
    });
    await settle();
    expect(runs.map((r) => r.agentId)).toEqual([PING, PONG, PING, PONG]);
  });
});
