import { describe, expect, it } from 'vitest';
import {
  agentApprovalsResponseSchema,
  agentRunDetailResponseSchema,
  agentRunsResponseSchema,
  agentsResponseSchema,
  authConfigResponseSchema,
  chatChannelsResponseSchema,
  chatMessagesPageSchema,
  handoffsResponseSchema,
  meResponseSchema,
  teamLimitsResponseSchema,
  teamSettingsResponseSchema,
} from './api-responses.ts';
import { contractIssues, MAX_CONTRACT_ISSUES, tolerantEnum } from './wire-schema.ts';
import { serverHealthSchema } from './server-contract.ts';
import { z } from 'zod';

const ID = '00000000-0000-4000-8000-000000000001';
const AT = '2026-11-29T10:00:00.000Z';

const user = { id: ID, email: 'ala@example.com', name: 'Ala', avatarUrl: null, createdAt: AT };
const me = { user, orgs: [{ id: ID, name: 'Ul', slug: 'ul', createdAt: AT, role: 'owner' }], settings: { theme: 'dark' } };

const channel = {
  id: ID,
  orgId: ID,
  projectId: null,
  kind: 'public',
  name: 'ogólny',
  topic: '',
  createdBy: ID,
  createdAt: AT,
  archivedAt: null,
  isDefault: true,
  isMember: true,
  myRole: 'member',
  lastReadAt: null,
  unread: 0,
  mentions: 0,
  lastMessageAt: null,
  memberCount: 3,
};

const message = {
  id: ID,
  channelId: ID,
  threadId: null,
  author: { kind: 'user', id: ID },
  body: 'cześć',
  mentions: [],
  reactions: [{ emoji: '👍', userIds: [ID] }],
  attachments: [],
  replyCount: 0,
  metadata: {},
  editedAt: null,
  deletedAt: null,
  createdAt: AT,
  lastReplyAt: null,
};

const agent = {
  id: ID,
  orgId: ID,
  slug: 'pszczola',
  name: 'Pszczoła',
  avatar: null,
  role: 'dev',
  description: '',
  persona: '',
  instructions: '',
  model: 'sonnet',
  provider: 'claude',
  skills: [],
  apps: [],
  permissions: 'ask_first',
  knowledgeScope: { kind: 'org' },
  authorId: ID,
  version: '1.0.0',
  source: 'custom',
  status: 'idle',
  createdAt: AT,
  updatedAt: AT,
  traits: [],
  runnerTarget: 'server',
  sourceSlug: null,
  statusReason: null,
  statusRunId: null,
  turn: 0,
  lastRunAt: null,
  archivedAt: null,
};

const run = {
  id: ID,
  agentId: ID,
  orgId: ID,
  actingUserId: ID,
  status: 'succeeded',
  prompt: 'zrób to',
  context: { channelId: ID },
  result: 'gotowe',
  error: null,
  usage: null,
  startedAt: AT,
  finishedAt: AT,
  payer: { userId: ID, name: 'Ala', rule: 'caller' },
  provider: 'claude',
  model: null,
  runner: 'server',
  cwd: null,
  eventCount: 2,
};

const approval = {
  id: ID,
  runId: ID,
  agentId: ID,
  orgId: ID,
  actingUserId: ID,
  kind: 'tool',
  title: 'Bash',
  detail: 'ls',
  tool: 'Bash',
  input: { command: 'ls' },
  status: 'pending',
  decidedBy: null,
  comment: null,
  createdAt: AT,
  decidedAt: null,
};

const settings = { visibility: 'org', selectedUserIds: [], acceptsRequests: true, autoAcceptFrom: [], autoAcceptMinFree5h: 50, autoAcceptMaxTurns: null, defaultRunner: 'server' };

const handoff = {
  id: ID,
  orgId: ID,
  requesterId: ID,
  requesterName: 'Ala',
  executorId: ID,
  executorName: 'Ola',
  agentId: ID,
  agentName: 'Pszczoła',
  prompt: 'przejrzyj PR',
  source: { kind: 'manual', title: 'PR' },
  estimate: '',
  maxTurns: null,
  maxMinutes: null,
  runnerTarget: null,
  status: 'pending',
  autoAccepted: false,
  comment: null,
  runId: null,
  usage: null,
  createdAt: AT,
  decidedAt: null,
  finishedAt: null,
  expiresAt: AT,
};

describe('response contracts (PLQ-422): today’s payloads', () => {
  it('parse every migrated endpoint', () => {
    expect(meResponseSchema.parse(me)).toEqual(me);
    expect(authConfigResponseSchema.parse({ google: false, devLogin: true, version: '1.0.0' }).devLogin).toBe(true);
    expect(serverHealthSchema.parse({ ok: true, version: '1.0.0', contractRevision: 1, capabilities: ['dm-tabs'] }).ok).toBe(true);
    expect(chatChannelsResponseSchema.parse({ channels: [channel] })).toEqual({ channels: [channel] });
    expect(chatMessagesPageSchema.parse({ messages: [message], hasMore: false })).toEqual({ messages: [message], hasMore: false });
    expect(agentsResponseSchema.parse({ agents: [agent] })).toEqual({ agents: [agent] });
    expect(agentRunsResponseSchema.parse({ runs: [run] })).toEqual({ runs: [run] });
    expect(agentApprovalsResponseSchema.parse({ approvals: [approval] })).toEqual({ approvals: [approval] });
    expect(teamSettingsResponseSchema.parse({ settings })).toEqual({ settings });
    expect(handoffsResponseSchema.parse({ handoffs: [handoff] })).toEqual({ handoffs: [handoff] });
    const limits = {
      members: [
        {
          userId: ID,
          name: 'Ala',
          email: 'a@x',
          avatarUrl: null,
          me: true,
          limits: null,
          fiveHour: null,
          sevenDay: null,
          available: null,
          acceptsRequests: true,
          autoAcceptsViewer: false,
          devices: [],
          online: true,
        },
      ],
      suggestedUserId: null,
    };
    expect(teamLimitsResponseSchema.parse(limits)).toEqual(limits);
  });

  it('reject a body that breaks the contract', () => {
    expect(meResponseSchema.safeParse({ user: { ...user, id: 7 }, orgs: [], settings: {} }).success).toBe(false);
    expect(chatMessagesPageSchema.safeParse({ messages: [{ ...message, mentions: null }], hasMore: false }).success).toBe(false);
    expect(agentsResponseSchema.safeParse({ items: [agent] }).success).toBe(false);
    expect(agentRunsResponseSchema.safeParse({ runs: [{ ...run, eventCount: '2' }] }).success).toBe(false);
  });
});

describe('response contracts: an older server', () => {
  it('omits optional (newer) fields', () => {
    const { payer: _payer, ...oldRun } = run;
    expect(agentRunsResponseSchema.parse({ runs: [oldRun] }).runs[0]?.payer).toBeUndefined();
    const oldChannel = { ...channel };
    expect(chatChannelsResponseSchema.parse({ channels: [oldChannel] }).channels[0]?.notificationLevel).toBeUndefined();
    expect(serverHealthSchema.parse({ ok: true }).contractRevision).toBeUndefined();
    const detail = agentRunDetailResponseSchema.parse({ run: oldRun, agent: null, events: [], approvals: [], live: false });
    expect(detail.restrictions).toBeUndefined();
  });
});

describe('response contracts: a newer server', () => {
  it('lets unknown fields through untouched (loose objects)', () => {
    const parsed = agentsResponseSchema.parse({ agents: [{ ...agent, mood: 'busy' }], nextCursor: 'x' });
    expect(parsed.agents[0]).toMatchObject({ mood: 'busy' });
  });

  it('degrades unknown enum values to the documented, most conservative fallback', () => {
    expect(meResponseSchema.parse({ ...me, orgs: [{ ...me.orgs[0], role: 'superowner' }] }).orgs[0]?.role).toBe('member');
    expect(chatChannelsResponseSchema.parse({ channels: [{ ...channel, kind: 'forum', notificationLevel: 'digest' }] }).channels[0]).toMatchObject({ kind: 'private', notificationLevel: 'mentions' });
    expect(agentsResponseSchema.parse({ agents: [{ ...agent, permissions: 'yolo', status: 'sleeping' }] }).agents[0]).toMatchObject({ permissions: 'read_only', status: 'idle' });
    expect(agentRunsResponseSchema.parse({ runs: [{ ...run, status: 'paused', runtime: 'cloud' }] }).runs[0]).toMatchObject({ status: 'running', runtime: null });
    expect(agentApprovalsResponseSchema.parse({ approvals: [{ ...approval, status: 'delegated' }] }).approvals[0]?.status).toBe('cancelled');
    expect(teamSettingsResponseSchema.parse({ settings: { ...settings, visibility: 'friends' } }).settings.visibility).toBe('nobody');
    expect(handoffsResponseSchema.parse({ handoffs: [{ ...handoff, status: 'snoozed' }] }).handoffs[0]?.status).toBe('expired');
  });

  it('renders an unknown message author as a system note, never as a person', () => {
    const page = chatMessagesPageSchema.parse({ messages: [{ ...message, author: { kind: 'bot', id: ID } }], hasMore: false });
    expect(page.messages[0]?.author).toEqual({ kind: 'system' });
  });

  it('drops a payer with an unknown rule instead of mislabelling who pays (D9)', () => {
    expect(agentRunsResponseSchema.parse({ runs: [{ ...run, payer: { userId: ID, name: 'Ala', rule: 'sponsor' } }] }).runs[0]?.payer).toBeUndefined();
  });

  it('skips run events of an unknown type, keeps the known ones', () => {
    const events = [
      { seq: 1, type: 'status', data: { type: 'status', status: 'running' }, createdAt: AT },
      { seq: 2, type: 'hologram', data: { type: 'hologram' }, createdAt: AT },
      { seq: 3, type: 'done', data: { type: 'done', result: null, status: 'succeeded' }, createdAt: AT },
    ];
    const detail = agentRunDetailResponseSchema.parse({ run, agent, events, approvals: [approval], live: false, restrictions: [] });
    expect(detail.events.map((e) => e.seq)).toEqual([1, 3]);
    expect(agentRunDetailResponseSchema.safeParse({ run, agent, events: [{ seq: 'x', type: 'status', data: {}, createdAt: AT }], approvals: [], live: false }).success).toBe(false);
  });
});

describe('wire-schema helpers', () => {
  it('tolerantEnum accepts known values and maps the rest', () => {
    const s = tolerantEnum(['a', 'b'], 'a');
    expect(s.parse('b')).toBe('b');
    expect(s.parse('zzz')).toBe('a');
    expect(s.safeParse(3).success).toBe(false);
  });

  it('contractIssues gives bounded dotted paths', () => {
    const r = z.object({ list: z.array(z.number()) }).safeParse({ list: Array.from({ length: 30 }, () => 'x') });
    expect(r.success).toBe(false);
    if (r.success) return;
    const issues = contractIssues(r.error);
    expect(issues).toHaveLength(MAX_CONTRACT_ISSUES);
    expect(issues[0]?.path).toBe('list.0');
  });
});
