import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  a2aCardPreviewResponseSchema,
  a2aExposureResponseSchema,
  a2aExposuresResponseSchema,
  agentApprovalsResponseSchema,
  agentDetailResponseSchema,
  agentResponseSchema,
  agentRunDetailResponseSchema,
  agentRunResponseSchema,
  agentRunsResponseSchema,
  agentsResponseSchema,
  agentChainSettingsResponseSchema,
  agentFeedbackSummarySchema,
  autoDecisionsResponseSchema,
  autonomyViewSchema,
  chainBrakesResponseSchema,
  continueRunPreviewSchema,
  egressSettingsResponseSchema,
  instructionProposalsResponseSchema,
  limitPausesResponseSchema,
  permissionRulesResponseSchema,
  planFirstChannelResponseSchema,
  runDecisionsResponseSchema,
  runLimitPauseResponseSchema,
  runPlansResponseSchema,
  runToolRefusalsResponseSchema,
  stopRulesListingSchema,
  worktreeCleanupListingSchema,
  agentOptionsResponseSchema,
  agentsRuntimeResponseSchema,
  agentUsageResponseSchema,
  authConfigResponseSchema,
  catalogItemResponseSchema,
  devicesResponseSchema,
  knowledgeMemoriesResponseSchema,
  orgMembersResponseSchema,
  providerLimitsResponseSchema,
  providersResponseSchema,
  providerStatusResponseSchema,
  runActivityResponseSchema,
  runUsageResponseSchema,
  runWorkSummariesResponseSchema,
  serverLoginsResponseSchema,
  chatChannelsResponseSchema,
  chatMessagesPageSchema,
  conversationResponseSchema,
  dashboardDataSchema,
  dashboardUsageResponseSchema,
  deviceResponseSchema,
  handoffsResponseSchema,
  hostRunnerInfoSchema,
  inboxCountResponseSchema,
  inboxReadAllResponseSchema,
  inboxResponseSchema,
  localSessionsResponseSchema,
  meResponseSchema,
  openedConversationResponseSchema,
  openedDmResponseSchema,
  pairingInfoResponseSchema,
  pairingPollResponseSchema,
  pairingStartResponseSchema,
  preferredDeviceResponseSchema,
  projectReposResponseSchema,
  projectsResponseSchema,
  registerDeviceResponseSchema,
  remindersWidgetResponseSchema,
  runnerInstallCommandResponseSchema,
  runnerPairingTokensResponseSchema,
  remoteAgentsResponseSchema,
  sentMessageResponseSchema,
  serverHealthSchema,
  tailscaleStatusSchema,
  teamLimitsResponseSchema,
  teamSettingsResponseSchema,
  type AuthTokenResponse,
} from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';
import { fakeState, writeFakePlugins } from './fake-provider.ts';

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse;

async function get(url: string, token = ala.token): Promise<unknown> {
  const res = await t.app.inject({ method: 'GET', url, headers: t.bearer(token) });
  expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
  return res.json();
}

async function send(method: 'POST' | 'PUT' | 'PATCH', url: string, payload: object): Promise<unknown> {
  const res = await t.app.inject({ method, url, headers: t.bearer(ala.token), payload });
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

function expectContract(schema: z.ZodType, body: unknown): void {
  const r = schema.safeParse(body);
  expect(r.success ? [] : r.error.issues).toEqual([]);
}

beforeAll(async () => {
  fakeState();
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({
    modules: ['chat', 'agents', 'team', 'runners', 'dashboard', 'a2a', 'knowledge', 'marketplace'],
    env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk', HIVE_TEAM_BACKGROUND: '0' },
  });
  ala = await t.login('ala@contracts.test', 'Ala');
});

afterAll(async () => {
  await t?.close();
  if (pluginsDir) await rm(pluginsDir, { recursive: true, force: true });
});

describe('server responses match the client contracts (PLQ-422)', () => {
  it('health, auth config and me', async () => {
    expectContract(serverHealthSchema, await get('/api/health'));
    expectContract(authConfigResponseSchema, await get('/auth/config'));
    expectContract(meResponseSchema, await get('/api/me'));
  });

  it('chat channels and messages', async () => {
    const channels = await get('/api/chat/channels');
    expectContract(chatChannelsResponseSchema, channels);
    expectContract(chatChannelsResponseSchema, await get('/api/chat/channels/browse'));
    const channelId = chatChannelsResponseSchema.parse(channels).channels[0]!.id;
    await send('POST', `/api/chat/channels/${channelId}/messages`, { body: 'Hi team' });
    const page = await get(`/api/chat/channels/${channelId}/messages`);
    expectContract(chatMessagesPageSchema, page);
    expect(chatMessagesPageSchema.parse(page).messages.length).toBeGreaterThan(0);
  });

  it('agents, runs and approvals', async () => {
    const created = await send('POST', '/api/agents', { name: 'Kontrakt', permissions: 'ask_first' });
    expectContract(agentResponseSchema, created);
    const agentId = agentResponseSchema.parse(created).agent.id;
    expectContract(agentsResponseSchema, await get('/api/agents'));
    const started = await send('POST', `/api/agents/${agentId}/runs`, { prompt: 'hi' });
    expectContract(agentRunResponseSchema, started);
    const runId = agentRunResponseSchema.parse(started).run.id;
    await t.bus.idle();
    expectContract(agentRunsResponseSchema, await get(`/api/agents/${agentId}/runs`));
    expectContract(agentRunsResponseSchema, await get('/api/agents/runs'));
    expectContract(agentDetailResponseSchema, await get(`/api/agents/${agentId}`));
    expectContract(agentRunDetailResponseSchema, await get(`/api/agents/runs/${runId}`));
    expectContract(agentApprovalsResponseSchema, await get('/api/agents/approvals'));
  });

  it('agent providers, usage, activity and pickers', async () => {
    const created = agentResponseSchema.parse(await send('POST', '/api/agents', { name: 'Usage', permissions: 'ask_first' }));
    const agentId = created.agent.id;
    const runId = agentRunResponseSchema.parse(await send('POST', `/api/agents/${agentId}/runs`, { prompt: 'hi' })).run.id;
    await t.bus.idle();
    expectContract(agentOptionsResponseSchema, await get('/api/agents/options'));
    expectContract(providersResponseSchema, await get('/api/agents/providers'));
    expectContract(providerStatusResponseSchema, await get('/api/agents/providers/claude/status'));
    expectContract(providerLimitsResponseSchema, await get('/api/agents/providers/claude/limits'));
    expectContract(serverLoginsResponseSchema, await get('/api/agents/providers/server-logins'));
    expectContract(agentsRuntimeResponseSchema, await get('/api/agents/runtime'));
    expectContract(agentUsageResponseSchema, await get(`/api/agents/${agentId}/usage?days=30`));
    expectContract(runUsageResponseSchema, await get(`/api/agents/runs/${runId}/usage`));
    expectContract(runActivityResponseSchema, await get(`/api/agents/runs/${runId}/activity`));
    const summaries = await get(`/api/agents/runs/summaries?ids=${runId}`);
    expectContract(runWorkSummariesResponseSchema, summaries);
    expect(runWorkSummariesResponseSchema.parse(summaries).summaries).toHaveLength(1);
    await send('POST', '/api/runners/devices', { name: 'Laptop', os: 'linux' });
    const devices = await get('/api/runners/devices');
    expectContract(devicesResponseSchema, devices);
    expect(devicesResponseSchema.parse(devices).devices).toHaveLength(1);
    await send('POST', '/api/knowledge/memories', { content: 'Replies stay short' });
    const memories = await get('/api/knowledge/memories');
    expectContract(knowledgeMemoriesResponseSchema, memories);
    expect(knowledgeMemoriesResponseSchema.parse(memories).memories.length).toBeGreaterThan(0);
    expectContract(knowledgeMemoriesResponseSchema, await get(`/api/knowledge/memories?agentId=${agentId}&limit=50`));
    expectContract(catalogItemResponseSchema, await get('/api/marketplace/items/agent/implementer'));
    const me = meResponseSchema.parse(await get('/api/me'));
    expectContract(orgMembersResponseSchema, await get(`/api/orgs/${me.orgs[0]!.id}/members`));
  });

  it('agent decisions, limits, plans and policies', async () => {
    const agentId = agentResponseSchema.parse(await send('POST', '/api/agents', { name: 'Policies', permissions: 'ask_first' })).agent.id;
    const runId = agentRunResponseSchema.parse(await send('POST', `/api/agents/${agentId}/runs`, { prompt: 'hi' })).run.id;
    await t.bus.idle();
    const channelId = chatChannelsResponseSchema.parse(await get('/api/chat/channels')).channels[0]!.id;
    expectContract(runDecisionsResponseSchema, await get(`/api/agents/runs/${runId}/decisions`));
    expectContract(runPlansResponseSchema, await get(`/api/agents/runs/${runId}/plans`));
    expectContract(runPlansResponseSchema, await get(`/api/agents/plans/channel/${channelId}`));
    expectContract(planFirstChannelResponseSchema, await get(`/api/agents/plan-first/channels/${channelId}`));
    expectContract(runLimitPauseResponseSchema, await get(`/api/agents/runs/${runId}/limit-pause`));
    expectContract(limitPausesResponseSchema, await get(`/api/agents/limit-pauses/channel/${channelId}`));
    expectContract(chainBrakesResponseSchema, await get(`/api/agents/chain-brakes/channel/${channelId}`));
    expectContract(agentChainSettingsResponseSchema, await get('/api/agents/chain-settings'));
    expectContract(continueRunPreviewSchema, await get(`/api/agents/runs/${runId}/continue`));
    expectContract(runToolRefusalsResponseSchema, await get(`/api/agents/runs/${runId}/tool-refusals`));
    expectContract(autonomyViewSchema, await get(`/api/agents/autonomy?agent=${agentId}`));
    expectContract(autoDecisionsResponseSchema, await get('/api/agents/autonomy/decisions?limit=50'));
    expectContract(egressSettingsResponseSchema, await get('/api/agents/egress'));
    await send('POST', '/api/agents/stop-rules', { label: 'No deploys', pattern: 'deploy prod' });
    const stops = await get('/api/agents/stop-rules');
    expectContract(stopRulesListingSchema, stops);
    expect(stopRulesListingSchema.parse(stops).custom).toHaveLength(1);
    expectContract(worktreeCleanupListingSchema, await get('/api/agents/worktree-cleanups'));
    expectContract(permissionRulesResponseSchema, await get('/api/agents/permission-rules'));
    expectContract(instructionProposalsResponseSchema, await get(`/api/agents/${agentId}/proposals?status=pending`));
    expectContract(agentFeedbackSummarySchema, await get(`/api/agents/${agentId}/feedback?days=30`));
  });

  it('team settings, limits and handoffs', async () => {
    expectContract(teamSettingsResponseSchema, await get('/api/team/settings'));
    expectContract(teamSettingsResponseSchema, await send('PUT', '/api/team/settings', { visibility: 'org' }));
    expectContract(teamLimitsResponseSchema, await get('/api/team/limits'));
    expectContract(handoffsResponseSchema, await get('/api/team/handoffs'));
  });
  it('runners: devices, pairing, host runner and the lists around them', async () => {
    const created = await send('POST', '/api/runners/devices', { name: 'Laptop', os: 'linux' });
    expectContract(registerDeviceResponseSchema, created);
    const deviceId = registerDeviceResponseSchema.parse(created).device.id;
    expectContract(devicesResponseSchema, await get('/api/runners/devices'));
    expectContract(deviceResponseSchema, await send('PATCH', `/api/runners/devices/${deviceId}`, { sandbox: { enabled: true, paths: [{ path: '~/data', access: 'read' }] } }));
    expectContract(preferredDeviceResponseSchema, await send('PUT', '/api/runners/preferred-device', { deviceId }));
    expectContract(preferredDeviceResponseSchema, await get('/api/runners/preferred-device'));
    const started = await t.app.inject({ method: 'POST', url: '/api/runners/pairings', payload: { name: 'vps-1', os: 'linux' } });
    expectContract(pairingStartResponseSchema, started.json());
    const pairing = pairingStartResponseSchema.parse(started.json());
    expectContract(pairingInfoResponseSchema, await get(`/api/runners/pairings/${pairing.userCode}`));
    const polled = await t.app.inject({ method: 'POST', url: `/api/runners/pairings/${pairing.pairingId}/poll`, payload: { pollToken: pairing.pollToken } });
    expectContract(pairingPollResponseSchema, polled.json());
    expectContract(hostRunnerInfoSchema, await get('/api/runners/host'));
    expectContract(localSessionsResponseSchema, await get('/api/runners/local-sessions'));
    expectContract(tailscaleStatusSchema, await get('/api/runners/tailscale'));
    expectContract(runnerInstallCommandResponseSchema, await send('POST', '/api/runners/install-command', { useAsMyDevice: true }));
    expectContract(runnerPairingTokensResponseSchema, await get('/api/runners/pairing-tokens'));
    expectContract(projectsResponseSchema, await get('/api/projects'));
    expectContract(projectReposResponseSchema, await get('/api/repos'));
    const orgId = meResponseSchema.parse(await get('/api/me')).orgs[0]!.id;
    expectContract(orgMembersResponseSchema, await get(`/api/orgs/${orgId}/members`));
  });
  it('dashboard, inbox and asking an agent from the dashboard', async () => {
    const created = await send('POST', '/api/agents', { name: 'Pulpit', permissions: 'ask_first' });
    const agentId = agentResponseSchema.parse(created).agent.id;
    const dm = await send('POST', '/api/chat/dms', { members: [{ kind: 'agent', id: agentId }] });
    expectContract(openedDmResponseSchema, dm);
    const channelId = openedDmResponseSchema.parse(dm).channel.id;
    const conversation = await send('POST', `/api/chat/channels/${channelId}/conversations`, {});
    expectContract(openedConversationResponseSchema, conversation);
    const conversationId = openedConversationResponseSchema.parse(conversation).conversation.id;
    expectContract(sentMessageResponseSchema, await send('POST', `/api/chat/channels/${channelId}/messages`, { body: 'Hi', conversationId }));
    await t.bus.idle();
    await send('PUT', '/api/me/features/inbox', { enabled: true });
    expectContract(dashboardDataSchema, await get('/api/dashboard'));
    expectContract(inboxResponseSchema, await get('/api/dashboard/inbox?filter=all&limit=50'));
    expectContract(inboxCountResponseSchema, await get('/api/dashboard/inbox/count'));
    expectContract(conversationResponseSchema, await get(`/api/dashboard/inbox/conversation?channelId=${channelId}`));
    expectContract(inboxReadAllResponseSchema, await send('POST', '/api/dashboard/inbox/read-all', { filter: 'all' }));
    expectContract(remindersWidgetResponseSchema, await get('/api/dashboard/reminders'));
    expectContract(dashboardUsageResponseSchema, await get('/api/dashboard/usage?tzOffset=-60'));
  });

  it('a2a exposures and remote agents', async () => {
    const created = await send('POST', '/api/agents', { name: 'Wystawiony', permissions: 'ask_first' });
    const agentId = agentResponseSchema.parse(created).agent.id;
    expectContract(a2aExposuresResponseSchema, await get('/api/a2a/exposures'));
    expectContract(a2aExposureResponseSchema, await send('PUT', `/api/a2a/exposures/${agentId}`, { enabled: true }));
    expectContract(a2aCardPreviewResponseSchema, await get(`/api/a2a/exposures/${agentId}/card`));
    expectContract(remoteAgentsResponseSchema, await get('/api/a2a/remote-agents'));
  });
});
