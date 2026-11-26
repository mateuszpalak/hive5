import { randomUUID } from 'node:crypto';
import type { Agent, AgentRunEvent, AgentRunHandle, AgentRunResult, AgentsService, ChatService, Id, Message, PostMessageInput, RunAgentOptions } from '@hive/contracts';
import type { TestApp } from '../../../../test/helpers.ts';

export interface FakeRun {
  agentId: Id;
  options: RunAgentOptions;
  cancelled: boolean;
  cancel?: () => Promise<void>;
}

/**
 * Agents service double: agents are real rows in `agents` (A2A tables reference them), runs are
 * simulated. Prompt containing "wolno" runs until cancelled, "zepsuj" fails, anything else
 * succeeds with `Odpowiedź na: <prompt>`.
 */
export async function createFakeAgents(t: TestApp) {
  const agents = new Map<Id, Agent>();
  const runs: FakeRun[] = [];

  const service = {
    async addAgent(orgId: Id, input: { slug: string; name: string; role?: string; description?: string; skills?: string[] }): Promise<Agent> {
      const [row] = await t.db<{ id: Id; createdAt: string; updatedAt: string }[]>`
        INSERT INTO agents (org_id, slug, name, role, description, skills)
        VALUES (${orgId}, ${input.slug}, ${input.name}, ${input.role ?? ''}, ${input.description ?? ''}, ${input.skills ?? []})
        RETURNING id, created_at, updated_at`;
      const agent: Agent = {
        id: row!.id,
        orgId,
        slug: input.slug,
        name: input.name,
        avatar: null,
        role: input.role ?? '',
        description: input.description ?? '',
        persona: '',
        instructions: '',
        model: 'sonnet',
        provider: 'claude',
        skills: input.skills ?? [],
        apps: [],
        permissions: 'ask_first',
        knowledgeScope: { kind: 'org' },
        authorId: null,
        version: '1.4.0',
        source: 'custom',
        status: 'idle',
        createdAt: row!.createdAt,
        updatedAt: row!.updatedAt,
      } as Agent;
      agents.set(agent.id, agent);
      return agent;
    },
    runs,
    async runAgent(agentId: Id, options: RunAgentOptions): Promise<AgentRunHandle> {
      const agent = agents.get(agentId);
      if (!agent) throw new Error('unknown agent');
      const run: FakeRun = { agentId, options, cancelled: false };
      runs.push(run);
      const runId = randomUUID();
      const listeners = new Set<(e: AgentRunEvent) => void>();
      const events: AgentRunEvent[] = [];
      const emit = (e: AgentRunEvent) => {
        events.push(e);
        for (const l of listeners) l(e);
      };
      let finish!: (r: AgentRunResult) => void;
      const done = new Promise<AgentRunResult>((r) => (finish = r));
      setTimeout(() => {
        emit({ type: 'status', status: 'running' });
        if (options.prompt.includes('wolno')) return; // until cancel()
        if (options.prompt.includes('zepsuj')) {
          emit({ type: 'error', message: 'Brak połączonego konta Claude' });
          finish({ runId, status: 'failed', result: null, error: 'Brak połączonego konta Claude' });
          return;
        }
        emit({ type: 'message', text: 'Myślę…' });
        const result = `Odpowiedź na: ${options.prompt}`;
        emit({ type: 'done', result, status: 'succeeded' });
        finish({ runId, status: 'succeeded', result, error: null });
      }, 5);
      const handle: AgentRunHandle = {
        runId,
        agentId,
        events: (async function* () {
          yield* events;
        })(),
        onEvent(l) {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        done,
        async cancel() {
          run.cancelled = true;
          emit({ type: 'done', result: null, status: 'cancelled' });
          finish({ runId, status: 'cancelled', result: null, error: 'Anulowano' });
        },
      };
      run.cancel = () => handle.cancel();
      return handle;
    },
    getAgent: async (id: Id) => agents.get(id) ?? null,
    getAgentBySlug: async (orgId: Id, slug: string) => [...agents.values()].find((a) => a.orgId === orgId && a.slug === slug) ?? null,
    listAgents: async (orgId: Id) => [...agents.values()].filter((a) => a.orgId === orgId),
    canReadRun: async () => true,
    getRun: async () => null,
  };
  t.services.provide('agents', service as unknown as AgentsService);
  return service;
}

/** Chat service double recording posted messages. */
export function createFakeChat(t: TestApp, channels: Map<Id, { orgId: Id }>) {
  const posted: PostMessageInput[] = [];
  const service = {
    posted,
    async getChannel(id: Id) {
      const c = channels.get(id);
      return c ? { id, orgId: c.orgId, projectId: null, kind: 'public', name: 'ogolny', topic: '', createdBy: randomUUID(), createdAt: new Date().toISOString(), archivedAt: null } : null;
    },
    canWrite: async () => true,
    canRead: async () => true,
    async postMessage(input: PostMessageInput): Promise<Message> {
      posted.push(input);
      return {
        id: randomUUID(),
        channelId: input.channelId,
        threadId: input.threadId ?? null,
        author: input.author,
        body: input.body,
        mentions: [],
        reactions: [],
        attachments: [],
        replyCount: 0,
        metadata: input.metadata ?? {},
        editedAt: null,
        deletedAt: null,
        createdAt: new Date().toISOString(),
      };
    },
  };
  t.services.provide('chat', service as unknown as ChatService);
  return service;
}

export function userMessage(input: { channelId: Id; authorId: Id; body: string; threadId?: Id | null }): Message {
  return {
    id: randomUUID(),
    channelId: input.channelId,
    threadId: input.threadId ?? null,
    author: { kind: 'user', id: input.authorId },
    body: input.body,
    mentions: [],
    reactions: [],
    attachments: [],
    replyCount: 0,
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: new Date().toISOString(),
  };
}
