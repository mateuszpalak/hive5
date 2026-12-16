import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConversationResponse, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat', 'agents', 'dashboard'], env: { HIVE_DASHBOARD_BACKGROUND: '0' } });
});

afterAll(async () => {
  await t.close();
});

describe('inbox conversation authors', () => {
  it('names a message author that is an archived agent', async () => {
    const ala = await t.login('ala@example.com', 'Ala');
    const orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
    const created = await t.app.inject({ method: 'POST', url: '/api/chat/channels', headers: t.bearer(ala.token), payload: { name: 'team', kind: 'public' } });
    const channelId: Id = created.json<{ channel: { id: Id } }>().channel.id;
    const [agent] = await t.db<{ id: Id }[]>`INSERT INTO agents (org_id, slug, name, archived_at) VALUES (${orgId}, 'retired', 'Retired bot', now()) RETURNING id`;
    const [root] = await t.db<
      { id: Id }[]
    >`INSERT INTO chat_messages (org_id, channel_id, author_kind, author_id, body) VALUES (${orgId}, ${channelId}, 'user', ${ala.user.id}, 'Who did this?') RETURNING id`;
    await t.db`INSERT INTO chat_messages (org_id, channel_id, thread_id, author_kind, author_id, body) VALUES (${orgId}, ${channelId}, ${root!.id}, 'agent', ${agent!.id}, 'I did')`;
    const res = await t.app.inject({ method: 'GET', url: `/api/dashboard/inbox/conversation?channelId=${channelId}&threadId=${root!.id}`, headers: t.bearer(ala.token) });
    expect(res.statusCode).toBe(200);
    expect(res.json<ConversationResponse>().messages.map((m) => [m.author.name, m.body])).toEqual([
      ['Ala', 'Who did this?'],
      ['Retired bot', 'I did'],
    ]);
  });
});
