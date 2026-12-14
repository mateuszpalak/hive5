import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor, AuthTokenResponse, CreateTaskInput, KnowledgeService, MemoryItem, Task, TasksService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent, ProviderInfo } from '../types.ts';
import { addFakeVersion, fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

let t: TestApp;
let owner: AuthTokenResponse;
let member: AuthTokenResponse;
let pluginsDir: string;
let catalogDir: string;
const createdTasks: { input: CreateTaskInput; actor: Actor }[] = [];

const memory = (content: string, kind: 'user' | 'agent' = 'user'): MemoryItem => ({
  id: crypto.randomUUID(),
  orgId: '',
  owner: { kind, id: 'x' },
  content,
  tags: [],
  createdAt: new Date().toISOString(),
});

const fakeKnowledge = {
  search: async () => [],
  write: async () => {
    throw new Error('n/a');
  },
  get: async () => null,
  remember: async (i) => ({ ...memory(i.content, i.owner.kind), owner: i.owner }),
  recall: async (i) => (i.owner.kind === 'user' ? [memory('Likes concise answers')] : [memory('The repo uses pnpm', 'agent')]),
  guidelinesFor: async () => ({ docs: [], text: '### TypeScript\nUse strict mode.' }),
} satisfies Pick<KnowledgeService, 'search' | 'write' | 'get' | 'remember' | 'recall' | 'guidelinesFor'> as unknown as KnowledgeService;

const fakeTasks = {
  async createTask(input: CreateTaskInput, actor: Actor) {
    createdTasks.push({ input, actor });
    return { id: crypto.randomUUID(), number: createdTasks.length, title: input.title, status: 'todo', orgId: input.orgId, projectId: input.projectId } as Task;
  },
  updateTask: async () => {
    throw new Error('n/a');
  },
  getTask: async () => null,
} as unknown as TasksService;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function createAgent(token: string, extra: Record<string, unknown> = {}): Promise<AgentDetails> {
  const res = await api<{ agent: AgentDetails }>('POST', '/api/agents', token, {
    name: 'Code Reviewer',
    role: 'Code reviewer',
    persona: 'Matter-of-fact and kind.',
    traits: ['thorough', 'concise'],
    instructions: 'Check security and readability.',
    skills: ['review-checklist'],
    permissions: 'ask_first',
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.agent;
}

async function runAndWait(token: string, agentId: string, prompt: string): Promise<{ run: AgentRunDetails; events: PersistedRunEvent[] }> {
  const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, token, { prompt });
  expect(started.status).toBe(201);
  const runId = started.body.run.id;
  await t.services.agents.getRun(runId);
  const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<unknown> } | null }).getHandle(runId);
  await handle?.done;
  await t.bus.idle();
  const res = await api<{ run: AgentRunDetails; events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${runId}`, token);
  return res.body;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-agents-catalog-'));
  const skillDir = join(catalogDir, 'skills', 'review-checklist', '1.0.0');
  await mkdir(skillDir, { recursive: true });
  await writeFile(join(skillDir, 'manifest.json'), JSON.stringify({ kind: 'skill', slug: 'review-checklist', name: 'Review checklist', version: '1.0.0', description: 'Code review checklist' }));
  await writeFile(join(skillDir, 'SKILL.md'), '# Review checklist\n\n- tests\n- security\n');
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  t.services.provide('knowledge', fakeKnowledge);
  t.services.provide('tasks', fakeTasks);
  t.services.provide('chatTasks', fakeTasks);
  t.services.provide('agentTasks', fakeTasks);
  owner = await t.login('owner@example.com', 'Ola Owner');
  member = await t.login('jan@example.com', 'Jan');
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

beforeEach(() => {
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
  s.prompts.length = 0;
});

describe('agent definitions', () => {
  it('creates, lists, updates and archives agents with permission checks', async () => {
    const agent = await createAgent(member.token);
    expect(agent).toMatchObject({ slug: 'code-reviewer', source: 'custom', status: 'idle', traits: ['thorough', 'concise'], authorId: member.user.id, runnerTarget: 'my-device' });

    const second = await createAgent(member.token);
    expect(second.slug).toBe('code-reviewer-2');

    const list = await api<{ agents: AgentDetails[] }>('GET', '/api/agents', owner.token);
    expect(list.body.agents.map((a) => a.slug)).toEqual(expect.arrayContaining(['code-reviewer', 'code-reviewer-2']));

    const patched = await api<{ agent: AgentDetails }>('PATCH', `/api/agents/${agent.id}`, owner.token, { name: 'Reviewer', permissions: 'read_only' });
    expect(patched.status).toBe(200);
    expect(patched.body.agent).toMatchObject({ name: 'Reviewer', permissions: 'read_only', slug: 'code-reviewer' });
    const otherAgent = await createAgent(owner.token, { name: 'Owner agent' });
    expect((await api('PATCH', `/api/agents/${otherAgent.id}`, member.token, { name: 'x' })).status).toBe(403);

    expect((await api('DELETE', `/api/agents/${second.id}`, member.token)).status).toBe(204);
    expect((await api('GET', `/api/agents/${second.id}`, member.token)).status).toBe(404);
    const after = await api<{ agents: AgentDetails[] }>('GET', '/api/agents', owner.token);
    expect(after.body.agents.some((a) => a.id === second.id)).toBe(false);
  });

  it('PATCH changes only the given fields (no defaults for omitted ones)', async () => {
    const agent = await createAgent(member.token, {
      name: 'Full',
      permissions: 'full',
      model: 'opus',
      apps: [],
      knowledgeScope: { kind: 'org' },
      runnerTarget: 'my-device',
      persona: 'Persona',
    });
    const res = await api<{ agent: AgentDetails }>('PATCH', `/api/agents/${agent.id}`, member.token, { description: 'description change' });
    expect(res.status).toBe(200);
    const { description, updatedAt: _u, version: _v, ...rest } = res.body.agent as AgentDetails & { updatedAt?: string; version?: string };
    const { description: _d, updatedAt: _u2, version: _v2, ...before } = agent as AgentDetails & { updatedAt?: string; version?: string };
    expect(description).toBe('description change');
    expect(rest).toMatchObject({ ...before, status: rest.status });
    expect(rest).toMatchObject({
      permissions: 'full',
      model: 'opus',
      traits: ['thorough', 'concise'],
      skills: ['review-checklist'],
      persona: 'Persona',
      runnerTarget: 'my-device',
      instructions: 'Check security and readability.',
    });
  });

  it('validates input', async () => {
    expect((await api('POST', '/api/agents', member.token, { name: '' })).status).toBe(400);
    const codex = await api<{ error: { message: string } }>('POST', '/api/agents', member.token, { name: 'X', provider: 'codex' });
    expect(codex.status).toBe(400);
    expect(codex.body.error.message).toMatch(/available soon/);
    expect((await api('POST', '/api/agents', member.token, { name: 'X', model: 'gpt-5' })).status).toBe(400);
    expect((await api('POST', '/api/agents', member.token, { name: 'X', runnerTarget: 'somewhere' })).status).toBe(400);
    expect((await api('POST', '/api/agents', member.token, { name: 'X', runnerTarget: 'device:abc' })).status).toBe(400);
  });

  it('takes a chosen bee hue or an uploaded PNG, JPEG or WebP image as the avatar (D113)', async () => {
    expect((await api('POST', '/api/agents', member.token, { name: 'X', avatar: 'data:image/svg+xml;base64,PHN2Zz4=' })).status).toBe(400);
    expect((await api('POST', '/api/agents', member.token, { name: 'X', avatar: `https://x.test/${'a'.repeat(2100)}` })).status).toBe(400);
    expect((await api('POST', '/api/agents', member.token, { name: 'X', avatar: `data:image/png;base64,${'A'.repeat(16_000)}` })).status).toBe(400);
    const uploaded = await createAgent(member.token, { name: 'Uploaded', avatar: `data:image/webp;base64,${'A'.repeat(8000)}` });
    expect(uploaded.avatar).toMatch(/^data:image\/webp;base64,A{8000}$/);
    const hued = await createAgent(member.token, { name: 'Hued', avatar: 'bee:3' });
    expect(hued.avatar).toBe('bee:3');
    for (const a of [uploaded, hued]) expect((await api('DELETE', `/api/agents/${a.id}`, member.token)).status).toBe(204);
  });

  it('answers 400 validation_failed for malformed route params', async () => {
    for (const url of ['/api/agents/not-a-uuid', '/api/agents/runs/not-a-uuid', '/api/agents/approvals/not-a-uuid/rule-options', '/api/agents/providers/Not_A_Provider/status']) {
      const res = await api<{ error: { code: string } }>('GET', url, member.token);
      expect(res.status, url).toBe(400);
      expect(res.body.error.code, url).toBe('validation_failed');
    }
  });

  it('offers skills, apps and providers for the form', async () => {
    const res = await api<{ skills: { slug: string; installed: boolean }[]; providers: ProviderInfo[] }>('GET', '/api/agents/options', member.token);
    expect(res.body.skills).toEqual([expect.objectContaining({ slug: 'review-checklist', installed: true })]);
    expect(res.body.providers.map((p) => [p.id, p.status])).toEqual([
      ['claude', 'stable'],
      ['codex', 'coming_soon'],
    ]);
  });
});

describe('runs', () => {
  it('runs an agent with the acting user, persists the transcript and tracks seen status', async () => {
    const agent = await createAgent(member.token, { name: 'Helper' });
    const { run, events } = await runAndWait(member.token, agent.id, 'hey');
    expect(run).toMatchObject({ status: 'succeeded', result: 'Hi! hey', actingUserId: member.user.id, usage: { inputTokens: 10, outputTokens: 3 } });
    expect(events.map((e) => e.type)).toEqual(['status', 'thinking', 'message', 'usage', 'done']);
    expect(JSON.stringify(events[1])).toContain('Network: not restricted.');

    const session = fakeState().sessions[0]!;
    expect(session.configDir).toBe(join(t.config.dataDir, 'users', member.user.id, 'claude'));
    expect(session.permissionMode).toBe('ask_first');
    expect(session.systemPrompt).toContain('You are **Helper** (Code reviewer)');
    expect(session.systemPrompt).toContain('Traits: thorough, concise.');
    expect(session.systemPrompt).toContain('Check security and readability.');
    expect(session.systemPrompt).toContain('Use strict mode.');
    expect(session.systemPrompt).toContain('Likes concise answers');
    expect(session.systemPrompt).toContain('The repo uses pnpm');
    expect(session.tools.map((x) => x.name)).toEqual(
      expect.arrayContaining(['search_knowledge', 'write_knowledge', 'remember', 'recall', 'create_task', 'update_task', 'post_message', 'request_approval']),
    );

    const skill = await readFile(join(session.cwd, '.claude/skills/review-checklist/SKILL.md'), 'utf8');
    expect(skill).toMatch(/^---\nname: "review-checklist"\ndescription: "Code review checklist"\n---/);

    const forOwner = await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, owner.token);
    expect(forOwner.body.agent.status).toBe('done');
    await api('POST', `/api/agents/${agent.id}/seen`, member.token);
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, member.token)).body.agent.status).toBe('idle');
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, owner.token)).body.agent.status).toBe('done');

    const history = await api<{ runs: AgentRunDetails[] }>('GET', `/api/agents/${agent.id}/runs`, member.token);
    expect(history.body.runs).toHaveLength(1);
    expect(history.body.runs[0]).toMatchObject({ runtime: 'sdk', sandbox: 'none' });
    expect((await api<{ server: string; sandbox: string }>('GET', '/api/agents/runtime', member.token)).body).toEqual({ server: 'sdk', sandbox: 'none', serverAgents: true });
  });

  it('resumes the provider session within a conversation', async () => {
    const agent = await createAgent(member.token, { name: 'Talker' });
    const first = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'one', conversationKey: 'dm-1' });
    await (t.services.agents as unknown as { getHandle(id: string): { done: Promise<unknown> } }).getHandle(first.body.run.id).done;
    const second = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'two', conversationKey: 'dm-1' });
    await (t.services.agents as unknown as { getHandle(id: string): { done: Promise<unknown> } }).getHandle(second.body.run.id).done;
    const [s1, s2] = fakeState().sessions;
    expect(s1!.resumeSessionId).toBeUndefined();
    expect(s2!.resumeSessionId).toMatch(/^fake-session-/);
  });

  it('gives agents working Hive5 tools', async () => {
    const agent = await createAgent(member.token, { name: 'Planner', permissions: 'full' });
    const projectRes = await api<{ project: { id: string } }>('POST', '/api/projects', owner.token, { name: 'Hive5' });
    const projectId = projectRes.body.project.id;
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, {
      prompt: `tool:create_task ${JSON.stringify({ title: 'Write tests', priority: 'high' })}`,
      projectId,
    });
    expect(started.status).toBe(201);
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ status: string }> } }).getHandle(started.body.run.id);
    expect((await handle.done).status).toBe('succeeded');
    expect(createdTasks.at(-1)).toMatchObject({ input: { title: 'Write tests', projectId, priority: 'high' }, actor: { kind: 'agent', id: agent.id } });
  });

  it('blocks on approvals and continues after a decision', async () => {
    const agent = await createAgent(member.token, { name: 'Careful' });
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'approve' });
    const requested = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === started.body.run.id);
    await t.bus.idle();
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, member.token)).body.agent.status).toBe('blocked');

    const pending = await api<{ approvals: AgentApproval[] }>('GET', '/api/agents/approvals', member.token);
    expect(pending.body.approvals.map((a) => a.id)).toContain(requested.approval.id);
    expect(pending.body.approvals[0]).toMatchObject({ kind: 'tool', tool: 'Bash', title: 'Run command: ls' });
    const other = await t.login('ewa@example.com', 'Ewa');
    expect((await api('POST', `/api/agents/approvals/${requested.approval.id}`, other.token, { decision: 'approve' })).status).toBe(403);

    expect((await api('POST', `/api/agents/approvals/${requested.approval.id}`, member.token, { decision: 'approve', comment: 'OK' })).status).toBe(200);
    expect((await api('POST', `/api/agents/approvals/${requested.approval.id}`, member.token, { decision: 'reject' })).status).toBe(400);
    const done = await (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ result: string }> } }).getHandle(started.body.run.id).done;
    expect(done.result).toBe('approved');
    const detail = await api<{ events: PersistedRunEvent[] }>('GET', `/api/agents/runs/${started.body.run.id}`, member.token);
    expect(detail.body.events.map((e) => e.type)).toEqual(['status', 'thinking', 'approval_request', 'status', 'status', 'message', 'done']);
  });

  it('lists the approvals of a chat channel with risk chips and keeps a rejection reason as a lesson (idea F2)', async () => {
    const remembered: Parameters<KnowledgeService['remember']>[0][] = [];
    const origRemember = fakeKnowledge.remember;
    fakeKnowledge.remember = async (i) => {
      remembered.push(i);
      return origRemember(i);
    };
    try {
      const agent = await createAgent(member.token, { name: 'In chat' });
      const channelId = crypto.randomUUID();
      const triggerId = crypto.randomUUID();
      const handle = await t.services.agents.runAgent(agent.id, { prompt: 'approve', actingUserId: member.user.id, context: { channelId, chatMessageId: triggerId } });
      const requested = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === handle.runId);
      await t.bus.idle();

      const readers = new Set([member.user.id, owner.user.id]);
      t.services.provide('chat', { canRead: async (userId: string, id: string) => id === channelId && readers.has(userId), getChannel: async () => null, getMessage: async () => null } as never);
      const eve = await t.login('ewa-f2@example.com', 'Ewa');
      expect((await api('GET', `/api/agents/approvals/channel/${channelId}`, eve.token)).status).toBe(404);
      readers.add(eve.user.id);

      const mine = await api<{ approvals: AgentApproval[] }>('GET', `/api/agents/approvals/channel/${channelId}`, member.token);
      expect(mine.status).toBe(200);
      expect(mine.body.approvals).toHaveLength(1);
      expect(mine.body.approvals[0]).toMatchObject({
        id: requested.approval.id,
        status: 'pending',
        tool: 'Bash',
        risk: { level: 'low', traits: [] },
        chat: { channelId, triggerMessageId: triggerId, threadId: null },
      });
      expect(mine.body.approvals[0]!.input).toEqual({ command: 'ls' });
      const seen = await api<{ approvals: AgentApproval[] }>('GET', `/api/agents/approvals/channel/${channelId}`, eve.token);
      expect(seen.body.approvals[0]).toMatchObject({ id: requested.approval.id, input: null, detail: '', risk: { level: 'low' } });

      const rejected = await api<{ approval: AgentApproval; lesson: string | null }>('POST', `/api/agents/approvals/${requested.approval.id}`, member.token, {
        decision: 'reject',
        comment: 'Do not list the home directory',
      });
      expect(rejected.status).toBe(200);
      expect(rejected.body).toMatchObject({ approval: { status: 'rejected', comment: 'Do not list the home directory' }, lesson: 'shared' });
      expect(remembered.at(-1)).toMatchObject({ owner: { kind: 'agent', id: agent.id }, visibility: 'team', tags: ['lekcja', 'odmowa'] });
      expect(remembered.at(-1)!.content).toContain('Refusal reason: Do not list the home directory');
      expect((await handle.done).result).toBe('rejected');
      const after = await api<{ approvals: AgentApproval[] }>('GET', `/api/agents/approvals/channel/${channelId}`, eve.token);
      expect(after.body.approvals[0]).toMatchObject({ status: 'rejected', decidedBy: member.user.id });

      const second = await t.services.agents.runAgent(agent.id, { prompt: 'approve', actingUserId: member.user.id, context: { channelId } });
      const asked = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === second.runId);
      const byAdmin = await api<{ lesson: string | null }>('POST', `/api/agents/approvals/${asked.approval.id}`, owner.token, { decision: 'reject', comment: 'Too early' });
      expect(byAdmin.body.lesson).toBe('suggested');
      expect(remembered.at(-1)).toMatchObject({ owner: { kind: 'agent', id: agent.id }, visibility: 'owner', tags: ['lekcja', 'odmowa', 'sugestia'] });
      const third = await t.services.agents.runAgent(agent.id, { prompt: 'approve', actingUserId: member.user.id });
      const asked3 = await t.bus.waitFor('agent.approval.requested', (p) => p.approval.runId === third.runId);
      const count = remembered.length;
      const optOut = await api<{ lesson: string | null }>('POST', `/api/agents/approvals/${asked3.approval.id}`, member.token, { decision: 'reject', comment: 'No', lesson: false });
      expect(optOut.body.lesson).toBeNull();
      expect(remembered).toHaveLength(count);
    } finally {
      fakeKnowledge.remember = origRemember;
    }
  });

  it('fails clearly when the acting user has no connected account', async () => {
    fakeState().connected = false;
    const agent = await createAgent(member.token, { name: 'No account' });
    const { run, events } = await runAndWait(member.token, agent.id, 'hey');
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/AI accounts/);
    expect(events.find((e) => e.type === 'error')).toBeDefined();
  });

  it('cancels a running agent', async () => {
    const agent = await createAgent(member.token, { name: 'Long' });
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'wait' });
    await t.bus.waitFor('agent.run.event', (p) => p.runId === started.body.run.id && p.event.type === 'text_delta');
    expect((await api('POST', `/api/agents/runs/${started.body.run.id}/cancel`, member.token)).status).toBe(200);
    const done = await (t.services.agents as unknown as { getHandle(id: string): { done: Promise<{ status: string }> } }).getHandle(started.body.run.id).done;
    expect(done.status).toBe('cancelled');
    expect((await api('POST', `/api/agents/runs/${started.body.run.id}/cancel`, member.token)).status).toBe(400);
  });

  it("authorises live run topics for the run's participants only (PLQ-607: not admins)", async () => {
    const agent = await createAgent(member.token, { name: 'Topics' });
    const { run } = await runAndWait(member.token, agent.id, 'x');
    expect(await t.bus.authorizeTopic(member.user.id, `agent.run:${run.id}`)).toBe(true);
    expect(await t.bus.authorizeTopic(owner.user.id, `agent.run:${run.id}`)).toBe(false);
    expect(await t.bus.authorizeTopic(owner.user.id, 'agent.run:nope')).toBe(false);
  });

  it('without the runners module: the server mode takes "my-device" runs, a fixed device is refused (D60)', async () => {
    const agent = await createAgent(member.token, { name: 'Local', runnerTarget: 'my-device' });
    const ok = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'x' });
    expect(ok.status).toBe(201);
    expect(ok.body.run.runner).toBe('server');
    const res = await api<{ error: { message: string } }>('POST', `/api/agents/${agent.id}/runs`, member.token, { prompt: 'x', runnerTarget: 'device:abc' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/device/);
  });
});

describe('providers (AI accounts)', () => {
  it('lists, logs in, reads limits, logs out and updates the plugin', async () => {
    const list = await api<{ providers: ProviderInfo[] }>('GET', '/api/agents/providers', member.token);
    expect(list.body.providers[0]).toMatchObject({ id: 'claude', version: '1.0.0', updateAvailable: false, available: true, installed: true });
    expect(list.body.providers.find((p) => p.id === 'codex')).toMatchObject({ available: false, installed: false });

    fakeState().connected = false;
    const start = await api<{ login: { loginId: string; url: string } }>('POST', '/api/agents/providers/claude/login', member.token);
    expect(start.body.login.url).toMatch(/^https:\/\/claude\.ai/);
    const bad = await api<{ error: { code: string; message: string } }>('POST', '/api/agents/providers/claude/login/complete', member.token, { loginId: start.body.login.loginId, code: 'bad' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'provider_refused', message: 'The code was refused' });
    const changed = t.bus.waitFor('agent.provider.changed', (p) => p.userId === member.user.id);
    const ok = await api<{ status: { connected: boolean } }>('POST', '/api/agents/providers/claude/login/complete', member.token, { loginId: start.body.login.loginId, code: 'ok#state' });
    expect(ok.body.status.connected).toBe(true);
    await changed;

    const limits = await api<{ limits: { windows: { id: string; usedPercent: number }[] } }>('GET', '/api/agents/providers/claude/limits?force=1', member.token);
    expect(limits.body.limits.windows[0]).toMatchObject({ id: 'five_hour', usedPercent: 37 });

    const out = await api<{ status: { connected: boolean } }>('POST', '/api/agents/providers/claude/logout', member.token);
    expect(out.body.status.connected).toBe(false);
    expect(fakeState().loggedOut).toContain(member.user.id);

    expect((await api('GET', '/api/agents/providers/codex/status', member.token)).body).toMatchObject({ status: { connected: false } });
    expect((await api('POST', '/api/agents/providers/codex/login', member.token)).status).toBe(400);
    expect((await api('GET', '/api/agents/providers/nope/status', member.token)).status).toBe(404);

    await addFakeVersion(pluginsDir, '1.1.0');
    await t.plugins.activate('claude', '1.0.0');
    const withUpdate = await api<{ providers: ProviderInfo[] }>('GET', '/api/agents/providers', member.token);
    expect(withUpdate.body.providers[0]).toMatchObject({ version: '1.0.0', latestVersion: '1.1.0', updateAvailable: true });
    expect((await api('POST', '/api/agents/providers/claude/update', member.token)).status).toBe(403);
    const updated = await api<{ provider: ProviderInfo }>('POST', '/api/agents/providers/claude/update', owner.token);
    expect(updated.body.provider).toMatchObject({ version: '1.1.0', updateAvailable: false });
  });
});

let marketplaceProviders: unknown[] = [];

describe('marketplace sync', () => {
  it('creates and archives agents when marketplace items are installed/uninstalled', async () => {
    const orgId = (await api<{ orgs: { id: string }[] }>('GET', '/api/me', owner.token)).body.orgs[0]!.id;
    const dir = await mkdtemp(join(tmpdir(), 'hive-agent-item-'));
    await writeFile(join(dir, 'AGENT.md'), 'You are a QA tester.');
    const manifest = { kind: 'agent', slug: 'qa-tester', name: 'QA Tester', version: '1.2.0', description: 'Tests things', agent: { role: 'Tester', skills: ['review-checklist'] } };
    t.services.provide('marketplace', {
      list: async ({ kind }: { kind?: string }) => (kind === 'provider' ? marketplaceProviders : []),
      install: async () => {
        throw new Error('n/a');
      },
      uninstall: async () => {},
      getInstalled: async () => [],
      getInstalledItem: async ({ kind }: { kind: string }) =>
        kind === 'agent'
          ? {
              installation: { id: 'i', orgId, kind: 'agent', slug: 'qa-tester', version: '1.2.0', enabled: true, settings: {}, installedBy: owner.user.id, installedAt: '', updatedAt: '' },
              manifest,
              dir,
            }
          : null,
    } as never);
    const installation = { id: 'i', orgId, kind: 'agent' as const, slug: 'qa-tester', version: '1.2.0', enabled: true, settings: {}, installedBy: owner.user.id, installedAt: '', updatedAt: '' };
    await t.bus.emit('marketplace.installed', { installation });
    await t.bus.idle();
    const agent = await t.services.agents.getAgentBySlug(orgId, 'qa-tester');
    expect(agent).toMatchObject({ source: 'marketplace', version: '1.2.0', instructions: 'You are a QA tester.', role: 'Tester', skills: ['review-checklist'] });

    await t.bus.emit('marketplace.uninstalled', { orgId, kind: 'agent', slug: 'qa-tester' });
    await t.bus.idle();
    const list = await api<{ agents: AgentDetails[] }>('GET', '/api/agents', owner.token);
    expect(list.body.agents.some((a) => a.id === agent!.id)).toBe(false);
    expect(existsSync(dir)).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });

  it('marks providers installed from the org marketplace and passes the catalog icon', async () => {
    const orgId = (await api<{ orgs: { id: string }[] }>('GET', '/api/me', owner.token)).body.orgs[0]!.id;
    const installation = (enabled: boolean) => ({
      id: 'p',
      orgId,
      kind: 'provider',
      slug: 'claude',
      version: '1.0.0',
      enabled,
      settings: {},
      installedBy: owner.user.id,
      installedAt: '',
      updatedAt: '',
    });
    const providers = async () => (await api<{ providers: ProviderInfo[] }>('GET', '/api/agents/providers', member.token)).body.providers;

    marketplaceProviders = [{ kind: 'provider', slug: 'claude', icon: 'sparkles', installed: null }];
    expect((await providers()).find((p) => p.id === 'claude')).toMatchObject({ installed: false, icon: 'sparkles' });

    marketplaceProviders = [{ kind: 'provider', slug: 'claude', icon: 'sparkles', installed: installation(true) }];
    expect((await providers()).find((p) => p.id === 'claude')).toMatchObject({ installed: true, icon: 'sparkles' });

    marketplaceProviders = [{ kind: 'provider', slug: 'claude', icon: 'sparkles', installed: installation(false) }];
    expect((await providers()).find((p) => p.id === 'claude')).toMatchObject({ installed: false });

    expect((await api('GET', '/api/agents/providers/claude/status', member.token)).status).toBe(200);
    marketplaceProviders = [];
  });
});
