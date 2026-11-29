import { describe, expect, it } from 'vitest';
import {
  MARKETPLACE_KINDS,
  MARKETPLACE_KINDS_V3,
  agentApprovals,
  attributedApprover,
  canInvokeAgent,
  canUseOwnerCommands,
  canvasSetBodySchema,
  channelDaysLeft,
  channelTemplateSpecSchema,
  computeChannelExpiry,
  countedHumanApprovers,
  createReminderBodySchema,
  inboxConversationId,
  inboxItemMatches,
  isGateCardSatisfied,
  makeProvenance,
  mergeInboxItems,
  parseOwnerCommand,
  previewFeaturesFileSchema,
  provenanceHasOwnerAuthority,
  reminderPresetTime,
  renderTemplateVariables,
  resolveFeature,
  runProvenanceSchema,
  shouldNotify,
  sumUsage,
  templateVariables,
  type GateApprovalRecord,
  type InboxItem,
} from './index.ts';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const A1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('reminders', () => {
  it('resolves presets in local time', () => {
    const wed = new Date(2026, 10, 25, 14, 30); // Wednesday
    expect(reminderPresetTime('20m', wed)!.getTime() - wed.getTime()).toBe(20 * 60_000);
    expect(reminderPresetTime('3h', wed)!.getHours()).toBe(17);
    const tomorrow = reminderPresetTime('tomorrow', wed)!;
    expect([tomorrow.getDate(), tomorrow.getHours(), tomorrow.getMinutes()]).toEqual([26, 9, 0]);
    const nextWeek = reminderPresetTime('next_week', wed)!;
    expect([nextWeek.getDay(), nextWeek.getDate(), nextWeek.getHours()]).toEqual([1, 30, 9]);
    const monday = new Date(2026, 10, 30, 8, 0);
    expect(reminderPresetTime('next_week', monday)!.getDate()).toBe(7);
    expect(reminderPresetTime('custom', wed)).toBeNull();
  });

  it('validates bodies', () => {
    const at = '2026-11-26T09:00:00.000Z';
    expect(() => createReminderBodySchema.parse({ target: { kind: 'note' }, remindAt: at })).toThrow();
    expect(createReminderBodySchema.parse({ target: { kind: 'note' }, note: ' kupić mleko ', remindAt: at })).toMatchObject({ note: 'kupić mleko' });
    expect(createReminderBodySchema.parse({ target: { kind: 'message', channelId: U1, messageId: U2 }, remindAt: at }).target).toEqual({
      kind: 'message',
      channelId: U1,
      messageId: U2,
      threadId: null,
    });
  });
});

describe('channels: TTL and notifications', () => {
  it('computes expiry and days left', () => {
    expect(computeChannelExpiry('2026-11-01T10:00:00.000Z', 7)).toBe('2026-11-08T10:00:00.000Z');
    expect(computeChannelExpiry('2026-11-01T10:00:00.000Z', null)).toBeNull();
    expect(channelDaysLeft('2026-11-08T10:00:00.000Z', new Date('2026-11-06T11:00:00.000Z'))).toBe(2);
    expect(channelDaysLeft('2026-11-08T10:00:00.000Z', new Date('2026-11-09T00:00:00.000Z'))).toBe(0);
    expect(channelDaysLeft(null)).toBeNull();
  });

  it('is quiet by default', () => {
    const ch = { channelKind: 'public' as const, mentioned: false, isThreadReply: false };
    expect(shouldNotify(ch)).toBe(false);
    expect(shouldNotify({ ...ch, mentioned: true })).toBe(true);
    expect(shouldNotify({ ...ch, level: 'all' })).toBe(true);
    expect(shouldNotify({ ...ch, level: 'none', mentioned: true })).toBe(false);
    expect(shouldNotify({ ...ch, channelKind: 'dm' })).toBe(true);
    expect(shouldNotify({ ...ch, channelKind: 'dm', isAuthor: true })).toBe(false);
    expect(shouldNotify({ ...ch, isThreadReply: true, threadState: 'following' })).toBe(true);
    expect(shouldNotify({ ...ch, isThreadReply: true, level: 'all', threadState: 'muted' })).toBe(false);
    expect(shouldNotify({ ...ch, isThreadReply: true, threadState: 'muted', mentioned: true })).toBe(true);
  });

  it('parses owner commands', () => {
    expect(parseOwnerCommand('!stop')).toBe('stop');
    expect(parseOwnerCommand('  !RESET ')).toBe('reset');
    expect(parseOwnerCommand(`@[Code Reviewer](agent:${A1}) !off`)).toBe('off');
    expect(parseOwnerCommand('!stop proszę')).toBeNull();
    expect(parseOwnerCommand('zrób !stop')).toBeNull();
    expect(parseOwnerCommand('!start')).toBeNull();
  });
});

describe('agent safeguards', () => {
  it('derives provenance authority', () => {
    expect(makeProvenance('user', { actorId: U1, ownerId: U1 }).onBehalfOfOwner).toBe(true);
    expect(makeProvenance('user', { actorId: U2, ownerId: U1 }).onBehalfOfOwner).toBe(false);
    expect(makeProvenance('webhook', { sourceId: 'github:123' })).toEqual({ kind: 'webhook', sourceId: 'github:123', onBehalfOfOwner: false });
    expect(makeProvenance('schedule').onBehalfOfOwner).toBe(true);
    expect(makeProvenance('agent', { actorId: A1, parentOnBehalfOfOwner: true }).onBehalfOfOwner).toBe(true);
    expect(provenanceHasOwnerAuthority(undefined)).toBe(true);
    expect(runProvenanceSchema.parse({ kind: 'event', onBehalfOfOwner: false })).toEqual({ kind: 'event', onBehalfOfOwner: false });
    expect(() => runProvenanceSchema.parse({ kind: 'cron', onBehalfOfOwner: true })).toThrow();
  });

  it('applies the invocation policy', () => {
    const base = { ownerId: U1, callerIsChannelMember: true };
    expect(canInvokeAgent({ ...base, callerId: U2 })).toBe(true); // default: channel members
    expect(canInvokeAgent({ ...base, callerId: U2, callerIsChannelMember: false })).toBe(false);
    expect(canInvokeAgent({ ...base, callerId: U2, policy: { mode: 'owner', allowlist: [] } })).toBe(false);
    expect(canInvokeAgent({ ...base, callerId: U1, policy: { mode: 'owner', allowlist: [] } })).toBe(true);
    expect(canInvokeAgent({ ...base, callerId: U2, policy: { mode: 'allowlist', allowlist: [U2] } })).toBe(true);
    expect(canInvokeAgent({ ...base, callerId: U3, policy: { mode: 'allowlist', allowlist: [U2] } })).toBe(false);
    expect(canInvokeAgent({ ...base, callerId: U1, policy: { mode: 'nobody', allowlist: [] } })).toBe(false);
    expect(canInvokeAgent({ ...base, callerId: U1, disabled: true })).toBe(false);
    expect(canUseOwnerCommands({ callerId: U2, ownerId: U1, callerIsAdmin: false })).toBe(false);
    expect(canUseOwnerCommands({ callerId: U2, ownerId: U1, callerIsAdmin: true })).toBe(true);
  });

  it('sums usage with unknown costs', () => {
    const row = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 0 };
    expect(
      sumUsage([
        { ...row, costUsd: 0.1 },
        { ...row, costUsd: 0.2 },
        { ...row, costUsd: null },
      ]),
    ).toEqual({
      turns: 3,
      inputTokens: 30,
      outputTokens: 15,
      cacheReadTokens: 3,
      cacheWriteTokens: 0,
      costUsd: 0.3,
      costPartial: true,
    });
  });
});

describe('gate rules', () => {
  const at = (m: number) => `2026-11-26T10:${String(m).padStart(2, '0')}:00.000Z`;
  it('never counts agent approvals as human ones and attributes them to the owner', () => {
    const approvals: GateApprovalRecord[] = [
      { actor: { kind: 'agent', id: A1 }, agentOwnerId: U1, decision: 'approve', at: at(1) },
      { actor: { kind: 'user', id: U2 }, decision: 'approve', at: at(2) },
      { actor: { kind: 'user', id: U3 }, decision: 'approve', at: at(3) },
      { actor: { kind: 'user', id: U3 }, decision: 'reject', at: at(4) },
    ];
    expect(countedHumanApprovers(approvals)).toEqual([U2]);
    expect(attributedApprover(approvals[0]!)).toBe(U1);
    expect(agentApprovals(approvals)).toHaveLength(1);
    // the author's own approval is not an independent review
    expect(countedHumanApprovers([...approvals, { actor: { kind: 'user', id: U1 }, decision: 'approve', at: at(5) }], { authorUserIds: [U1] })).toEqual([U2]);
    expect(isGateCardSatisfied([{ state: 'met' }, { state: 'pending' }])).toBe(false);
    expect(isGateCardSatisfied([{ state: 'met' }])).toBe(true);
  });
});

describe('canvas and channel templates', () => {
  it('renders template variables', () => {
    expect(renderTemplateVariables('# {{ title }} ({{date}}) {{missing}}', { title: 'Awaria', date: '2026-11-26' })).toBe('# Awaria (2026-11-26) {{missing}}');
    expect(templateVariables('{{a}} {{b.c}} {{a}}')).toEqual(['a', 'b.c']);
    expect(() => canvasSetBodySchema.parse({ body: 'x', expectedRevision: -1 })).toThrow();
  });

  it('parses a channel template with defaults', () => {
    const spec = channelTemplateSpecSchema.parse({ type: 'incident', namePattern: 'inc-{{date}}-{{title}}', variables: [{ key: 'title', label: 'Tytuł', required: true }] });
    expect(spec).toMatchObject({ visibility: 'public', agents: [], ttlDays: null, canvas: null });
    expect(() => channelTemplateSpecSchema.parse({ namePattern: 'x', variables: [{ key: 'zła nazwa', label: 'x' }] })).toThrow();
    expect(MARKETPLACE_KINDS).toContain('channel-template');
    expect(MARKETPLACE_KINDS_V3).toEqual(MARKETPLACE_KINDS);
  });
});

describe('inbox', () => {
  const item = (over: Partial<InboxItem>): InboxItem => ({
    id: 'x',
    conversationId: 'x',
    kind: 'mention',
    tags: ['mentions'],
    title: 't',
    preview: '',
    link: '/',
    at: '2026-11-26T10:00:00.000Z',
    unread: true,
    needsAction: false,
    projectId: null,
    reply: { kind: 'none' },
    ...over,
  });
  it('merges by id and filters', () => {
    const a = item({ id: inboxConversationId.thread(U1, U2), at: '2026-11-26T10:00:00.000Z' });
    const a2 = { ...a, at: '2026-11-26T11:00:00.000Z', preview: 'nowsza' };
    const b = item({ id: 'b', kind: 'decision', tags: ['needs_action'], needsAction: true, projectId: U3, at: '2026-11-26T09:00:00.000Z' });
    const merged = mergeInboxItems([[a], [b, a2]]);
    expect(merged.map((i) => i.preview)).toEqual(['nowsza', '']);
    expect(inboxItemMatches(b, 'needs_action', null)).toBe(true);
    expect(inboxItemMatches(a, 'needs_action', null)).toBe(false);
    expect(inboxItemMatches(b, 'project', U3)).toBe(true);
    expect(inboxItemMatches(b, 'all', U1)).toBe(false);
    expect(inboxItemMatches(a, 'all', U1)).toBe(true);
  });
});

describe('preview features', () => {
  const d = { id: 'inbox', name: 'Skrzynka', description: '', platforms: ['web' as const, 'desktop' as const], default: false };
  it('resolves org flag, user toggle and platform', () => {
    expect(resolveFeature(d, {}).enabled).toBe(false);
    expect(resolveFeature(d, { userEnabled: true }).enabled).toBe(true);
    expect(resolveFeature(d, { userEnabled: true, orgEnabled: false }).enabled).toBe(false);
    expect(resolveFeature(d, { userEnabled: true, platform: 'mobile' }).enabled).toBe(false);
    expect(resolveFeature({ ...d, default: true }, {}).enabled).toBe(true);
  });
  it('rejects duplicate ids', () => {
    expect(() => previewFeaturesFileSchema.parse({ features: [d, d] })).toThrow();
  });
});
