import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actionProposalResponseSchema, actionProposalRef, type AgentDetails, type AuthTokenResponse, type CatalogItem, type CreateTaskInput, type Id, type ProposedAction } from '@hive/contracts';
import { forbidden, sm, type ModuleContext, type ServiceRegistry } from '../../../sdk.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';
import { proposeAction } from '../action-proposals.ts';
import { buildHiveTools } from '../tools.ts';
import { createLogger } from '../../../core/logger.ts';

const SILENT_LOG = createLogger({ level: 'silent' });

let t: TestApp;
let owner: AuthTokenResponse;
let member: AuthTokenResponse;
let orgId: Id;
let agent: AgentDetails;
let dmId: Id;
let projectId: Id;
const installs: { slug: string; actor: unknown }[] = [];
const tasks: { input: CreateTaskInput; actor: unknown }[] = [];
let installFails = false;

const skill = (slug: string, installed: boolean): CatalogItem => ({
  kind: 'skill',
  slug,
  name: slug === 'review' ? 'Review checklist' : slug,
  description: '',
  author: 'Hive5',
  icon: null,
  category: 'dev',
  latestVersion: '0.1.0',
  versions: ['0.1.0'],
  source: 'builtin',
  installed: installed ? ({ id: 'i' } as never) : null,
  updateAvailable: false,
});

const ctx = () => ({ db: t.db, services: t.services, identity: t.identity, log: t.log }) as unknown as ModuleContext;
const propose = (action: ProposedAction, channelId = dmId, actingUserId = owner.user.id) =>
  proposeAction(ctx(), { orgId, agentId: agent.id, runId: crypto.randomUUID(), actingUserId, channelId, action, reason: 'It is the next setup step.' });
const call = (token: string, method: 'GET' | 'POST', url: string) => t.app.inject({ method, url, headers: t.bearer(token) });
const proposalOf = (res: { json(): unknown }) => actionProposalResponseSchema.parse(res.json()).proposal;

async function created(action: ProposedAction, channelId?: Id, actingUserId?: Id) {
  const r = await propose(action, channelId, actingUserId);
  if ('error' in r) throw new Error(r.error);
  return r.proposal;
}

beforeAll(async () => {
  const pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['chat', 'agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  owner = await t.login('owner691@example.com', 'Ola Owner');
  member = await t.login('member691@example.com', 'Max Member');
  orgId = (await t.identity.listOrgs(owner.user.id))[0]!.id;
  agent = (await t.app.inject({ method: 'POST', url: '/api/agents', headers: t.bearer(owner.token), payload: { name: 'Guide' } })).json<{ agent: AgentDetails }>().agent;
  t.services.provide('marketplace', {
    list: async () => [skill('review', false), skill('present', true)],
    install: async (input: { slug: string; actor: unknown }) => {
      if (installFails) throw forbidden(sm('onlyAdminInstallItem', { name: 'Review checklist' }));
      installs.push({ slug: input.slug, actor: input.actor });
      return { id: 'i' };
    },
    uninstall: async () => {},
    getInstalled: async () => [],
    getInstalledItem: async () => null,
  } as never);
  t.services.provide('agentTasks', {
    createTask: async (input: CreateTaskInput, actor: unknown) => {
      tasks.push({ input, actor });
      return { id: 'b5f0b1d4-1d6e-4f7e-9a40-6c7f1b8d3e21', title: input.title };
    },
  } as never);
  dmId = (
    await t.services.chat.ensureDirectChannel({
      orgId,
      members: [
        { kind: 'user', id: owner.user.id },
        { kind: 'agent', id: agent.id },
      ],
      createdBy: owner.user.id,
    })
  ).channelId;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: { ...t.bearer(owner.token), 'x-hive-org': orgId }, payload: { name: 'Web' } });
  projectId = p.json<{ project: { id: Id } }>().project.id;
});

afterAll(async () => {
  await t?.close();
});

beforeEach(() => {
  installs.length = 0;
  tasks.length = 0;
  installFails = false;
});

describe('propose_action (D110)', () => {
  it('is a read-only tool that only posts a proposal', async () => {
    const proposed: unknown[] = [];
    const tools = buildHiveTools({
      services: { optional: () => undefined } as unknown as ServiceRegistry,
      log: SILENT_LOG,
      agent: { id: 'a', name: 'Guide', orgId: 'o', ownerId: null, authorId: null, knowledgeScope: { kind: 'org' } },
      orgId: 'o',
      actingUserId: 'u',
      runId: 'r',
      context: {},
      requestApproval: async () => ({ approved: false, status: 'cancelled', comment: null, decidedBy: null }),
      proposeAction: async (input) => (proposed.push(input), { error: 'nope' }),
    });
    const tool = tools.find((x) => x.name === 'propose_action')!;
    expect(tool.readOnly).toBe(true);
    const res = await tool.handler(tool.inputSchema.parse({ action: { kind: 'create_channel', name: 'design' }, reason: 'A place for design talk.' }), { orgId: 'o', actingUserId: 'u' });
    expect(res.isError).toBe(true);
    expect(proposed).toEqual([{ action: { kind: 'create_channel', name: 'design', topic: '' }, reason: 'A place for design talk.' }]);
  });

  it('posts a card in the conversation; only people who read it see the proposal', async () => {
    const proposal = await created({ kind: 'install_item', itemKind: 'skill', slug: 'review' });
    expect(proposal).toMatchObject({ status: 'pending', addressedTo: owner.user.id, subjectName: 'Review checklist', result: null });
    const messages = (await call(owner.token, 'GET', `/api/chat/channels/${dmId}/messages`)).json<{ messages: { body: string; metadata: Record<string, unknown> }[] }>().messages;
    const card = messages.find((m) => actionProposalRef(m.metadata) === proposal.id);
    expect(card?.body).toBe('Proposed: install the skill "Review checklist" from the Marketplace.');
    expect((await call(member.token, 'GET', `/api/agents/action-proposals/${proposal.id}`)).statusCode).toBe(404);
    expect(proposalOf(await call(owner.token, 'GET', `/api/agents/action-proposals/${proposal.id}`)).status).toBe('pending');
  });

  it('refuses what cannot be done: an unknown or installed item, a project of another org', async () => {
    expect(await propose({ kind: 'install_item', itemKind: 'skill', slug: 'nope' })).toEqual({ error: 'There is no skill "nope" in the Marketplace.' });
    expect(await propose({ kind: 'install_item', itemKind: 'skill', slug: 'present' })).toEqual({ error: '"present" is already installed.' });
    expect(await propose({ kind: 'create_task', projectId: crypto.randomUUID(), title: 'x', description: '' })).toEqual({ error: 'There is no such project in this organization.' });
  });

  it('"Do it" runs the install as the person, with their role, once', async () => {
    const proposal = await created({ kind: 'install_item', itemKind: 'skill', slug: 'review' });
    const done = proposalOf(await call(owner.token, 'POST', `/api/agents/action-proposals/${proposal.id}/accept`));
    expect(done).toMatchObject({ status: 'done', result: { label: 'Review checklist', link: '/marketplace/item/skill/review', error: null } });
    expect(installs).toEqual([{ slug: 'review', actor: { id: owner.user.id, role: 'owner' } }]);
    expect((await call(owner.token, 'POST', `/api/agents/action-proposals/${proposal.id}/accept`)).statusCode).toBe(409);
    expect(installs).toHaveLength(1);
  });

  it('creates a task as the person and a public channel', async () => {
    const task = await created({ kind: 'create_task', projectId, title: 'Connect the repo', description: 'Settings → Projects' });
    expect(task.subjectName).toBe('Web');
    expect(proposalOf(await call(owner.token, 'POST', `/api/agents/action-proposals/${task.id}/accept`)).result).toMatchObject({
      label: 'Connect the repo',
      link: '/tasks/b5f0b1d4-1d6e-4f7e-9a40-6c7f1b8d3e21',
    });
    expect(tasks).toEqual([{ input: expect.objectContaining({ orgId, projectId, title: 'Connect the repo' }), actor: { kind: 'user', id: owner.user.id } }]);

    const channel = await created({ kind: 'create_channel', name: 'design', topic: 'Design talk' });
    const result = proposalOf(await call(owner.token, 'POST', `/api/agents/action-proposals/${channel.id}/accept`)).result!;
    expect(result).toMatchObject({ label: 'design', error: null });
    const channelId = result.link!.replace('/chat/', '');
    expect((await t.services.chat.getChannel(channelId))?.name).toBe('design');
  });

  it('only the person the run acted for decides; others in the channel only see it', async () => {
    const general = (await t.services.chat.listChannels(orgId)).find((c) => c.name === 'general')!;
    const proposal = await created({ kind: 'create_channel', name: 'ops', topic: '' }, general.id);
    expect((await call(member.token, 'GET', `/api/agents/action-proposals/${proposal.id}`)).statusCode).toBe(200);
    expect((await call(member.token, 'POST', `/api/agents/action-proposals/${proposal.id}/accept`)).statusCode).toBe(403);
    expect((await call(member.token, 'POST', `/api/agents/action-proposals/${proposal.id}/dismiss`)).statusCode).toBe(403);
    expect(proposalOf(await call(owner.token, 'POST', `/api/agents/action-proposals/${proposal.id}/dismiss`)).status).toBe('dismissed');
    expect((await call(owner.token, 'POST', `/api/agents/action-proposals/${proposal.id}/accept`)).statusCode).toBe(409);
  });

  it('records a refused action as failed, with the reason, and an expired card does nothing', async () => {
    installFails = true;
    const proposal = await created({ kind: 'install_item', itemKind: 'skill', slug: 'review' });
    const failed = proposalOf(await call(owner.token, 'POST', `/api/agents/action-proposals/${proposal.id}/accept`));
    expect(failed.status).toBe('failed');
    expect(failed.result?.error).toContain('Review checklist');

    const old = await created({ kind: 'create_channel', name: 'late', topic: '' });
    await t.db`UPDATE agent_action_proposals SET expires_at = now() - interval '1 minute' WHERE id = ${old.id}`;
    expect(proposalOf(await call(owner.token, 'GET', `/api/agents/action-proposals/${old.id}`)).status).toBe('expired');
    expect((await call(owner.token, 'POST', `/api/agents/action-proposals/${old.id}/accept`)).statusCode).toBe(409);
  });
});
