import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HiveEventMap, Id, InboxContributor, InboxResponse, InboxService, Reminder } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { ConversationResponse, RemindersWidgetResponse } from './inbox-routes.ts';
import type { DashboardUsageResponse } from './usage.ts';

let t: TestApp;
let ala: { token: string; id: Id };
let bob: { token: string; id: Id };
let orgId: Id;
let channelId: Id;
let projectChannelId: Id;
let projectId: Id;
const inboxEvents: HiveEventMap['inbox.changed'][] = [];

async function api<T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({
    method: method as 'GET',
    url,
    headers: t.bearer(token),
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return {
    status: res.statusCode,
    body: (res.body ? res.json() : undefined) as T,
  };
}
const inbox = (token: string, query = '') => api<InboxResponse>('GET', `/api/dashboard/inbox${query}`, token);
const post = (token: string, channel: Id, body: string, threadId?: Id) =>
  api<{ message: { id: Id } }>('POST', `/api/chat/channels/${channel}/messages`, token, { body, ...(threadId ? { threadId } : {}) });
const mention = (u: { id: Id }, name: string) => `@[${name}](user:${u.id})`;

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat', 'dashboard'], env: { HIVE_DASHBOARD_BACKGROUND: '0' } });
  const a = await t.login('ala@example.com', 'Ala');
  const b = await t.login('bob@example.com', 'Bob');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  t.bus.on('inbox.changed', (p) => void inboxEvents.push(p));
  const ch = await api('POST', '/api/chat/channels', ala.token, {
    name: 'team',
    kind: 'public',
  });
  channelId = ch.body.channel.id;
  await api('POST', `/api/chat/channels/${channelId}/join`, bob.token);
  const [p] = await t.db<{ id: Id }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${orgId}, 'Payments', 'payments') RETURNING id`;
  projectId = p!.id;
  const pc = await api('POST', '/api/chat/channels', ala.token, {
    name: 'platnosci',
    kind: 'public',
    projectId,
  });
  projectChannelId = pc.body.channel.id;
  await api('POST', `/api/chat/channels/${projectChannelId}/join`, bob.token);
});

afterAll(() => t?.close());

describe('feature flag', () => {
  it('is off by default and on after the own toggle', async () => {
    expect((await inbox(ala.token)).status).toBe(404);
    expect((await api('GET', '/api/dashboard/inbox/count', ala.token)).status).toBe(404);
    expect((await api('PUT', '/api/me/features/inbox', ala.token, { enabled: true })).status).toBe(200);
    expect((await api('PUT', '/api/me/features/inbox', bob.token, { enabled: true })).status).toBe(200);
    const res = await inbox(ala.token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      items: [],
      nextBefore: null,
      unavailable: [],
    });
  });

  it('widgets work without the flag', async () => {
    await api('PUT', '/api/me/features/inbox', bob.token, { enabled: false });
    expect((await api('GET', '/api/dashboard/reminders', bob.token)).status).toBe(200);
    expect((await api('GET', '/api/dashboard/usage', bob.token)).status).toBe(200);
    await api('PUT', '/api/me/features/inbox', bob.token, { enabled: true });
  });
});

describe('mentions, threads, state', () => {
  let mentionId: Id;
  it('a mention is a conversation answered in its thread', async () => {
    mentionId = (await post(bob.token, channelId, `${mention(ala, 'Ala')} can you take a look at the PR?`)).body.message.id;
    const res = await inbox(ala.token, '?filter=mentions');
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      id: `thread:${channelId}:${mentionId}`,
      kind: 'mention',
      unread: true,
      preview: expect.stringContaining('can you take a look'),
      reply: { kind: 'message', channelId, threadId: mentionId },
    });
    expect(res.body.counts).toMatchObject({ all: 1, mentions: 1 });
    // Bob does not see his own message
    expect((await inbox(bob.token)).body.items).toHaveLength(0);
  });

  it('replying in place collapses the mention into the thread and clears it', async () => {
    await post(ala.token, channelId, 'Sure, in a moment', mentionId);
    const ala1 = await inbox(ala.token);
    // the mention is answered (chat drops it) and nobody else replied since → no thread item
    expect(ala1.body.items.find((i) => i.conversationId === `thread:${channelId}:${mentionId}`)).toBeUndefined();
    // Bob now has a thread item (Ala replied in a thread he started)
    const bobInbox = await inbox(bob.token, '?filter=threads');
    expect(bobInbox.body.items[0]).toMatchObject({
      id: `thread:${channelId}:${mentionId}`,
      kind: 'thread_reply',
      unread: true,
      preview: 'Ala: Sure, in a moment',
    });
  });

  it('read / done / snooze state per item; new activity resurfaces it', async () => {
    const conv = `thread:${channelId}:${mentionId}`;
    const ref = [{ id: conv, conversationId: conv }];
    expect(
      (
        await api('POST', '/api/dashboard/inbox/state', bob.token, {
          items: ref,
          read: true,
        })
      ).status,
    ).toBe(200);
    expect((await inbox(bob.token)).body.items.find((i) => i.id === conv)?.unread).toBe(false);
    expect(inboxEvents.at(-1)).toEqual({
      userId: bob.id,
      conversationId: conv,
    });

    await api('POST', '/api/dashboard/inbox/state', bob.token, {
      items: ref,
      done: true,
    });
    expect((await inbox(bob.token)).body.items.find((i) => i.id === conv)).toBeUndefined();
    await new Promise((r) => setTimeout(r, 5));
    await post(ala.token, channelId, 'Done, approved', mentionId);
    expect((await inbox(bob.token)).body.items.find((i) => i.id === conv)).toMatchObject({ unread: true, preview: 'Ala: Done, approved' });

    const until = new Date(Date.now() + 3600_000).toISOString();
    expect(
      (
        await api('POST', '/api/dashboard/inbox/state', bob.token, {
          items: ref,
          snoozedUntil: new Date(Date.now() - 1000).toISOString(),
        })
      ).status,
    ).toBe(400);
    await api('POST', '/api/dashboard/inbox/state', bob.token, {
      items: ref,
      read: true,
      snoozedUntil: until,
    });
    expect((await inbox(bob.token)).body.items.find((i) => i.id === conv)).toBeUndefined();
    // the snooze ran out → back, unread
    await t.db`UPDATE dashboard_inbox_state SET snoozed_until = now() - interval '1 minute', read_at = now() - interval '1 hour' WHERE user_id = ${bob.id}`;
    expect((await inbox(bob.token)).body.items.find((i) => i.id === conv)?.unread).toBe(true);

    expect(
      (
        await api('POST', '/api/dashboard/inbox/state', bob.token, {
          items: ref,
        })
      ).status,
    ).toBe(400);
  });

  it('marks everything in a filter as read', async () => {
    await post(bob.token, channelId, `${mention(ala, 'Ala')} another thing`);
    const before = await inbox(ala.token);
    expect(before.body.counts.all).toBeGreaterThan(0);
    // the Inbox tab counter (no decisions waiting here: just the unread items)
    expect((await api('GET', '/api/dashboard/inbox/count', ala.token)).body).toEqual({ count: before.body.counts.all, unread: before.body.counts.all, needsAction: 0 });
    const res = await api<{ marked: number }>('POST', '/api/dashboard/inbox/read-all', ala.token, { filter: 'all' });
    expect(res.body.marked).toBe(before.body.counts.all);
    expect((await inbox(ala.token)).body.counts.all).toBe(0);
    expect((await api('GET', '/api/dashboard/inbox/count', ala.token)).body.count).toBe(0);
  });

  it('DMs land in their channel conversation', async () => {
    const dm = await api('POST', '/api/chat/dms', bob.token, {
      members: [{ kind: 'user', id: ala.id }],
    });
    const dmId = dm.body.channel.id as Id;
    await post(bob.token, dmId, 'Got a minute?');
    const item = (await inbox(ala.token, '?filter=mentions')).body.items.find((i) => i.kind === 'dm');
    expect(item).toMatchObject({
      id: `channel:${dmId}`,
      reply: { kind: 'message', channelId: dmId, threadId: null },
    });
  });

  it('filters by project', async () => {
    await post(bob.token, projectChannelId, `${mention(ala, 'Ala')} in the project`);
    const res = await inbox(ala.token, `?filter=project&projectId=${projectId}`);
    expect(res.body.items.length).toBe(1);
    expect(res.body.items[0]!.projectId).toBe(projectId);
    expect(res.body.counts.project).toBe(1);
    expect((await api('GET', `/api/dashboard/inbox/count?projectId=${projectId}`, ala.token)).body.count).toBeGreaterThanOrEqual(1);
    expect((await api('GET', `/api/dashboard/inbox/count?projectId=${crypto.randomUUID()}`, ala.token)).status).toBe(400);
    expect((await inbox(ala.token, '?filter=project')).status).toBe(400);
    expect((await inbox(ala.token, `?projectId=${crypto.randomUUID()}`)).status).toBe(400);
  });
});

describe('conversation and drafts', () => {
  it('returns thread messages with author names; hides channels the person cannot read', async () => {
    const root = (await post(ala.token, channelId, 'Rollout plan')).body.message.id;
    await post(bob.token, channelId, `Thanks ${mention(ala, 'Ala')}`, root);
    const res = await api<ConversationResponse>('GET', `/api/dashboard/inbox/conversation?channelId=${channelId}&threadId=${root}`, bob.token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      canWrite: true,
      threadId: root,
      draft: '',
      channel: { id: channelId, name: 'team' },
    });
    expect(res.body.messages.map((m) => [m.author.name, m.body])).toEqual([
      ['Ala', 'Rollout plan'],
      ['Bob', 'Thanks @Ala'],
    ]);
    const top = await api<ConversationResponse>('GET', `/api/dashboard/inbox/conversation?channelId=${channelId}`, bob.token);
    expect(top.body.messages.every((m) => m.threadId === null)).toBe(true);

    const priv = await api('POST', '/api/chat/channels', ala.token, {
      name: 'tajne',
      kind: 'private',
    });
    expect((await api('GET', `/api/dashboard/inbox/conversation?channelId=${priv.body.channel.id}`, bob.token)).status).toBe(404);
    expect((await api('GET', `/api/dashboard/inbox/conversation?channelId=${channelId}&threadId=${crypto.randomUUID()}`, bob.token)).status).toBe(404);
  });

  it('saves drafts per conversation and lists them under "Drafts"', async () => {
    const root = (await post(ala.token, channelId, 'Draft thread')).body.message.id;
    const saved = await api('PUT', '/api/dashboard/inbox/drafts', bob.token, {
      channelId,
      threadId: root,
      body: 'I will reply tomorrow',
    });
    expect(saved.status).toBe(200);
    const drafts = await inbox(bob.token, '?filter=drafts');
    expect(drafts.body.items).toHaveLength(1);
    expect(drafts.body.items[0]).toMatchObject({
      id: `draft:${channelId}:${root}`,
      kind: 'draft',
      unread: false,
      preview: 'I will reply tomorrow',
      reply: { kind: 'message', channelId, threadId: root },
    });
    expect(drafts.body.counts.drafts).toBe(0);
    const conv = await api<ConversationResponse>('GET', `/api/dashboard/inbox/conversation?channelId=${channelId}&threadId=${root}`, bob.token);
    expect(conv.body.draft).toBe('I will reply tomorrow');
    // drafts are private
    expect((await inbox(ala.token, '?filter=drafts')).body.items).toHaveLength(0);
    await api('PUT', '/api/dashboard/inbox/drafts', bob.token, {
      channelId,
      threadId: root,
      body: '  ',
    });
    expect((await inbox(bob.token, '?filter=drafts')).body.items).toHaveLength(0);
  });
});

describe('system replies in the viewer language (PLQ-491)', () => {
  const inboxIn = async (token: string, locale: 'en' | 'pl') => {
    const res = await t.app.inject({ method: 'GET', url: '/api/dashboard/inbox?filter=threads', headers: { ...t.bearer(token), 'x-hive-locale': locale } });
    return res.json() as InboxResponse;
  };
  const conversationIn = async (token: string, locale: 'en' | 'pl', root: Id) => {
    const res = await t.app.inject({ method: 'GET', url: `/api/dashboard/inbox/conversation?channelId=${channelId}&threadId=${root}`, headers: { ...t.bearer(token), 'x-hive-locale': locale } });
    return res.json() as ConversationResponse;
  };
  /** A thread Ala took part in whose latest reply is a system message with this body and metadata. */
  async function threadWithSystemReply(body: string, metadata: object): Promise<Id> {
    const root = (await post(ala.token, channelId, `System thread ${crypto.randomUUID()}`)).body.message.id;
    await post(ala.token, channelId, 'Watching this', root);
    await t.db`
      INSERT INTO chat_messages (org_id, channel_id, thread_id, author_kind, body, metadata)
      VALUES (${orgId}, ${channelId}, ${root}, 'system', ${body}, ${t.db.json(metadata as never)})`;
    return root;
  }
  const previewOf = (res: InboxResponse, root: Id) => res.items.find((i) => i.id === `thread:${channelId}:${root}`)?.preview;

  it('renders metadata.i18n for an English and a Polish viewer, like the conversation panel', async () => {
    const root = await threadWithSystemReply('Bob restored the channel from the archive.', { notice: true, i18n: { key: 'notice.channelRestored', params: { name: 'Bob' } } });
    expect(previewOf(await inboxIn(ala.token, 'en'), root)).toBe('Hive5: Bob restored the channel from the archive.');
    expect(previewOf(await inboxIn(ala.token, 'pl'), root)).toBe('Hive5: Kanał przywrócony z archiwum przez Bob.');
    expect((await conversationIn(ala.token, 'pl', root)).messages.at(-1)?.body).toBe('Kanał przywrócony z archiwum przez Bob.');

    const noParams = await threadWithSystemReply('The agents module is unavailable; the agent cannot reply now.', { kind: 'agent_unavailable', i18n: { key: 'notice.agentUnavailable' } });
    expect(previewOf(await inboxIn(ala.token, 'en'), noParams)).toBe('Hive5: The agents module is unavailable; the agent cannot reply now.');
    expect(previewOf(await inboxIn(ala.token, 'pl'), noParams)).toBe('Hive5: Moduł agentów jest niedostępny; agent nie może teraz odpowiedzieć.');
  });

  it('falls back to the stored body without a usable metadata.i18n', async () => {
    const plain = await threadWithSystemReply('Legacy notice without a translation', { notice: true });
    const unknown = await threadWithSystemReply('Notice with an unknown key', { i18n: { key: 'no.such.key' } });
    for (const locale of ['en', 'pl'] as const) {
      const res = await inboxIn(ala.token, locale);
      expect(previewOf(res, plain)).toBe('Hive5: Legacy notice without a translation');
      expect(previewOf(res, unknown)).toBe('Hive5: Notice with an unknown key');
    }
  });

  it('never reads metadata.i18n of a message written by a person', async () => {
    const root = (await post(ala.token, channelId, `Person thread ${crypto.randomUUID()}`)).body.message.id;
    await post(ala.token, channelId, 'Watching this', root);
    await t.db`
      INSERT INTO chat_messages (org_id, channel_id, thread_id, author_kind, author_id, body, metadata)
      VALUES (${orgId}, ${channelId}, ${root}, 'user', ${bob.id}, 'Plain words from Bob', ${t.db.json({ i18n: { key: 'notice.agentUnavailable' } } as never)})`;
    expect(previewOf(await inboxIn(ala.token, 'pl'), root)).toBe('Bob: Plain words from Bob');
  });
});

describe('agent activity and usage', () => {
  let agentId: Id;
  beforeAll(async () => {
    const [a] = await t.db<{ id: Id }[]>`INSERT INTO agents (org_id, slug, name) VALUES (${orgId}, 'reviewer', 'Reviewer') RETURNING id`;
    agentId = a!.id;
    const usage = (cost: number | null) =>
      t.db.json({
        inputTokens: 1000,
        outputTokens: 200,
        ...(cost === null ? {} : { costUsd: cost }),
      });
    await t.db`
      INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, provider, result, usage, started_at, finished_at, context) VALUES
        (${agentId}, ${orgId}, ${ala.id}, 'succeeded', 'Review the PR', 'claude', 'All good', ${usage(0.25)}, now(), now(), ${t.db.json({ channelId })}),
        (${agentId}, ${orgId}, ${ala.id}, 'blocked', 'Deploy', 'claude', null, null, now(), null, '{}'::jsonb),
        (${agentId}, ${orgId}, ${ala.id}, 'succeeded', 'Stare', 'claude', 'ok', ${usage(1)}, now() - interval '3 days', now() - interval '3 days', '{}'::jsonb),
        (${agentId}, ${orgId}, ${bob.id}, 'failed', 'Bob', 'claude', null, ${usage(null)}, now(), now(), '{}'::jsonb)`;
  });

  it('lists the person’s runs; blocked ones need action', async () => {
    const res = await inbox(ala.token, '?filter=agent_activity');
    expect(res.body.items.map((i) => i.title).sort()).toEqual(['Reviewer finished the work', 'Reviewer finished the work', 'Reviewer is waiting for your decision']);
    const done = res.body.items.find((i) => i.preview === 'All good')!;
    expect(done.reply).toEqual({ kind: 'message', channelId, threadId: null });
    const blocked = res.body.items.find((i) => i.ref?.['status'] === 'blocked')!;
    expect(blocked).toMatchObject({
      needsAction: true,
      reply: { kind: 'none' },
    });
    expect((await inbox(ala.token, '?filter=needs_action')).body.items.map((i) => i.id)).toContain(blocked.id);
    expect((await inbox(bob.token, '?filter=agent_activity')).body.items).toHaveLength(1);
  });

  it('cost today / 7 days per agent; owners see the org, members their own runs', async () => {
    const [{ hasTurns } = { hasTurns: false }] = await t.db<{ hasTurns: boolean }[]>`SELECT to_regclass('agent_turn_usage') IS NOT NULL AS has_turns`;
    if (hasTurns) {
      // per-turn rows win over the run's own usage; runs without turn rows (before v3) still count
      const [run] = await t.db<{ id: Id }[]>`SELECT id FROM agent_runs WHERE prompt = 'Review the PR'`;
      await t.db`
        INSERT INTO agent_turn_usage (run_id, agent_id, org_id, user_id, turn, provider, input_tokens, output_tokens, cost_usd) VALUES
          (${run!.id}, ${agentId}, ${orgId}, ${ala.id}, 1, 'claude', 500, 100, 0.1),
          (${run!.id}, ${agentId}, ${orgId}, ${ala.id}, 2, 'claude', 500, 100, NULL)`;
    }
    const own = await api<DashboardUsageResponse>('GET', '/api/dashboard/usage?tzOffset=0', ala.token);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ scope: 'org', source: hasTurns ? 'turns' : 'runs' });
    expect(own.body.last7Days.perDay).toHaveLength(7);
    if (hasTurns) {
      expect(own.body.today.totals).toMatchObject({ turns: 3, costUsd: 0.1, costPartial: true, inputTokens: 2000 });
      expect(own.body.last7Days.totals).toMatchObject({ turns: 4, costUsd: 1.1, inputTokens: 3000 });
    } else {
      expect(own.body.today.totals).toMatchObject({ turns: 2, costUsd: 0.25, costPartial: true });
      expect(own.body.last7Days.totals).toMatchObject({ turns: 3, costUsd: 1.25, inputTokens: 3000 });
    }
    expect(own.body.last7Days.perAgent).toEqual([{ agentId, name: 'Reviewer', totals: expect.objectContaining({ costUsd: hasTurns ? 1.1 : 1.25 }) }]);
    const mine = await api<DashboardUsageResponse>('GET', '/api/dashboard/usage', bob.token);
    expect(mine.body).toMatchObject({ scope: 'mine', today: { totals: { turns: 1, costUsd: 0, costPartial: true } } });
    expect((await api('GET', '/api/dashboard/usage?tzOffset=5000', ala.token)).status).toBe(400);
  });
});

describe('"Wait for me" runs (PLQ-617, D67 e1)', () => {
  it('say "finished, waiting for you" with a neutral item while the window is open; then they are ordinary activity', async () => {
    const c = await t.login('cara@example.com', 'Cara');
    const org = (await t.identity.listOrgs(c.user.id))[0]!.id;
    const [a] = await t.db<{ id: Id }[]>`INSERT INTO agents (org_id, slug, name) VALUES (${org}, 'builder', 'Builder') RETURNING id`;
    const wait = t.db.json({ waitForMe: true });
    const rows = await t.db<{ id: Id; prompt: string }[]>`
      INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, provider, result, started_at, finished_at, context, resume_window_ms, resume_released_at) VALUES
        (${a!.id}, ${org}, ${c.user.id}, 'succeeded', 'open', 'claude', 'ok', now(), now(), ${wait}, 3600000, NULL),
        (${a!.id}, ${org}, ${c.user.id}, 'succeeded', 'ended', 'claude', 'ok', now() - interval '2 hours', now() - interval '2 hours', ${wait}, 3600000, NULL),
        (${a!.id}, ${org}, ${c.user.id}, 'succeeded', 'released', 'claude', 'ok', now(), now(), ${wait}, 3600000, now()),
        (${a!.id}, ${org}, ${c.user.id}, 'succeeded', 'no window', 'claude', 'ok', now(), now(), ${wait}, NULL, NULL),
        (${a!.id}, ${org}, ${c.user.id}, 'succeeded', 'ends by itself', 'claude', 'ok', now(), now(), '{}'::jsonb, 3600000, NULL)
      RETURNING id, prompt`;
    await api('PUT', '/api/me/features/inbox', c.token, { enabled: true });
    const items = (await inbox(c.token, '?filter=agent_activity')).body.items;
    const byPrompt = (p: string) => items.find((i) => i.ref?.['runId'] === rows.find((r) => r.prompt === p)!.id)!;
    expect(byPrompt('open')).toMatchObject({ title: 'Builder finished, waiting for you', needsAction: false, ref: { waiting: '1' } });
    for (const p of ['ended', 'released', 'no window', 'ends by itself']) {
      expect(byPrompt(p).title).toBe('Builder finished the work');
      expect(byPrompt(p).ref?.['waiting']).toBeUndefined();
    }
    expect((await inbox(c.token, '?filter=needs_action')).body.items).toHaveLength(0);
  });
});

describe('reminders (chat module service)', () => {
  it('shows fired reminders of the owner; snooze and done go to the chat module', async () => {
    const created = await api<{ reminder: Reminder }>('POST', '/api/chat/reminders', ala.token, {
      target: { kind: 'note' },
      note: 'Send the report',
      remindAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(created.status).toBe(201);
    const id = created.body.reminder.id;
    let widget = await api<RemindersWidgetResponse>('GET', '/api/dashboard/reminders', ala.token);
    expect(widget.body).toMatchObject({ source: 'service', due: [] });
    expect(widget.body.upcoming.map((r) => r.id)).toEqual([id]);

    await t.db`UPDATE chat_reminders SET status = 'fired', remind_at = now() - interval '1 minute', fired_at = now() WHERE id = ${id}`;
    widget = await api<RemindersWidgetResponse>('GET', '/api/dashboard/reminders', ala.token);
    expect(widget.body.due.map((r) => r.id)).toEqual([id]);
    expect((await api<RemindersWidgetResponse>('GET', '/api/dashboard/reminders', bob.token)).body.due).toHaveLength(0);
    const items = (await inbox(ala.token, '?filter=reminders')).body.items;
    expect(items).toEqual([expect.objectContaining({ id: `reminder:${id}`, kind: 'reminder', reply: { kind: 'none' } })]);
    expect((await inbox(bob.token, '?filter=reminders')).body.items).toHaveLength(0);

    expect((await api('POST', `/api/dashboard/inbox/reminders/${id}/snooze`, bob.token, { remindAt: new Date(Date.now() + 60_000).toISOString() })).status).toBe(404);
    expect((await api('POST', `/api/dashboard/inbox/reminders/${id}/snooze`, ala.token, { remindAt: new Date(Date.now() - 60_000).toISOString() })).status).toBe(400);
    const sn = await api('POST', `/api/dashboard/inbox/reminders/${id}/snooze`, ala.token, { remindAt: new Date(Date.now() + 3600_000).toISOString() });
    expect(sn.status).toBe(200);
    expect(sn.body).toMatchObject({ propagated: true, reminder: { id, status: 'pending', snoozeCount: 1 } });
    expect((await inbox(ala.token, '?filter=reminders')).body.items).toHaveLength(0);

    await t.db`UPDATE chat_reminders SET status = 'fired', remind_at = now() - interval '1 second', fired_at = now() WHERE id = ${id}`;
    await t.db`UPDATE dashboard_inbox_state SET snoozed_until = now() - interval '1 second' WHERE item_id = ${`reminder:${id}`}`;
    expect((await inbox(ala.token, '?filter=reminders')).body.items).toHaveLength(1);
    const done = await api('POST', `/api/dashboard/inbox/reminders/${id}/done`, ala.token);
    expect(done.body).toMatchObject({ propagated: true, reminder: { status: 'done' } });
    expect((await inbox(ala.token, '?filter=reminders')).body.items).toHaveLength(0);
    const [row] = await t.db<{ status: string }[]>`SELECT status FROM chat_reminders WHERE id = ${id}`;
    expect(row!.status).toBe('done');
  });
});

describe('reminders (event mirror without the chat module)', () => {
  let t2: TestApp;
  let owner: { token: string; id: Id };
  let org2: Id;
  beforeAll(async () => {
    t2 = await createTestApp({ modules: ['dashboard'], env: { HIVE_DASHBOARD_BACKGROUND: '0' } });
    const a = await t2.login('ola@example.com', 'Ola');
    owner = { token: a.token, id: a.user.id };
    org2 = (await t2.identity.listOrgs(owner.id))[0]!.id;
    await t2.app.inject({ method: 'PUT', url: '/api/me/features/inbox', headers: t2.bearer(owner.token), payload: { enabled: true } });
  });
  afterAll(() => t2?.close());
  const call = async <T = any>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> => {
    const res = await t2.app.inject({ method: method as 'GET', url, headers: t2.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
  };
  const reminder = (over: Partial<Reminder> = {}): Reminder => ({
    id: crypto.randomUUID(),
    orgId: org2,
    userId: owner.id,
    target: { kind: 'note' },
    note: 'Call the customer',
    remindAt: new Date(Date.now() - 60_000).toISOString(),
    status: 'fired',
    snoozeCount: 0,
    firedAt: new Date().toISOString(),
    completedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  });

  it('builds the list from reminder events; snooze / done update the mirror', async () => {
    const r = reminder();
    const later = reminder({ status: 'pending', remindAt: new Date(Date.now() + 3600_000).toISOString(), firedAt: null, note: 'Later' });
    await t2.bus.emit('reminder.fired', { reminder: r });
    await t2.bus.emit('reminder.changed', { reminder: later, change: 'created' });
    await t2.bus.idle();
    const widget = await call<RemindersWidgetResponse>('GET', '/api/dashboard/reminders');
    expect(widget.body).toMatchObject({ source: 'mirror' });
    expect(widget.body.due.map((x) => x.id)).toEqual([r.id]);
    expect(widget.body.upcoming.map((x) => x.id)).toEqual([later.id]);
    expect((await call<InboxResponse>('GET', '/api/dashboard/inbox?filter=reminders')).body.items).toEqual([expect.objectContaining({ id: `reminder:${r.id}`, title: 'Call the customer' })]);

    const sn = await call('POST', `/api/dashboard/inbox/reminders/${r.id}/snooze`, { remindAt: new Date(Date.now() + 3600_000).toISOString() });
    expect(sn.body).toMatchObject({ propagated: false, reminder: { status: 'pending', snoozeCount: 1 } });
    expect((await call<InboxResponse>('GET', '/api/dashboard/inbox?filter=reminders')).body.items).toHaveLength(0);
    const done = await call('POST', `/api/dashboard/inbox/reminders/${later.id}/done`);
    expect(done.body).toMatchObject({ propagated: false, reminder: { status: 'done' } });
    expect((await call<RemindersWidgetResponse>('GET', '/api/dashboard/reminders')).body.upcoming.map((x) => x.id)).toEqual([r.id]);
    await t2.bus.emit('reminder.changed', { reminder: r, change: 'deleted' });
    await t2.bus.idle();
    expect((await call<RemindersWidgetResponse>('GET', '/api/dashboard/reminders')).body.upcoming).toHaveLength(0);
  });
  it('uses the agents usage service when it is available', async () => {
    const calls: { from: string; to: string; userId?: string }[] = [];
    const totals = (cost: number) => ({ turns: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: cost, costPartial: false });
    const fake = {
      usage: {
        report: async (f: { orgId: Id; userId?: Id; from: Date; to: Date }) => {
          calls.push({ from: f.from.toISOString(), to: f.to.toISOString(), ...(f.userId ? { userId: f.userId } : {}) });
          return { totals: totals(0.5), perDay: [], perAgent: [{ agentId: 'a1', name: 'Pisarz', totals: totals(0.5) }], from: f.from.toISOString(), to: f.to.toISOString() };
        },
      },
    };
    (t2.services.provide as (n: string, impl: unknown) => void)('agents', fake);
    const res = await call<DashboardUsageResponse>('GET', '/api/dashboard/usage?tzOffset=-60');
    expect(res.body).toMatchObject({ source: 'service', scope: 'org', today: { totals: { costUsd: 0.5 } }, last7Days: { totals: { costUsd: 3.5, turns: 7 } } });
    expect(res.body.last7Days.perAgent).toEqual([{ agentId: 'a1', name: 'Pisarz', totals: expect.objectContaining({ costUsd: 3.5 }) }]);
    // one report per local day, contiguous, the owner sees the whole org
    expect(calls).toHaveLength(7);
    expect(calls.every((c, k) => k === 0 || c.from === calls[k - 1]!.to)).toBe(true);
    expect(calls.every((c) => !c.userId)).toBe(true);
  });
});

describe('contributors', () => {
  it('merges dashboard decisions and registered inbox contributors; failures are reported', async () => {
    t.services.get('dashboard').register({
      id: 'fake-workflows',
      collect: async () => ({
        decisions: [
          {
            key: 'workflow_gate:r1:g',
            kind: 'workflow_gate',
            title: 'Approve the rollout',
            link: '/workflows/runs/r1',
            createdAt: new Date().toISOString(),
            ref: { runId: 'r1', nodeId: 'g' },
            from: 'Ala',
          },
        ],
      }),
    });
    const svc = t.services.get('inbox') as InboxService;
    const extra: InboxContributor = {
      id: 'zepsuty',
      collect: async () => Promise.reject(new Error('boom')),
    };
    svc.register(extra);
    // overriding a built-in source by id replaces it
    svc.register({ id: 'chat-threads', collect: async () => [] });
    const res = await inbox(bob.token, '?filter=needs_action');
    expect(res.body.items[0]).toMatchObject({
      id: 'workflow:r1:g',
      kind: 'decision',
      needsAction: true,
      reply: {
        kind: 'decision',
        ref: { runId: 'r1', nodeId: 'g', decisionKind: 'workflow_gate' },
      },
    });
    expect(res.body.unavailable).toEqual(['zepsuty']);
    expect((await inbox(bob.token, '?filter=threads')).body.items.filter((i) => i.kind === 'thread_reply')).toHaveLength(0);
  });
});
