import type { Id, IsoDate } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import type { InboxItemState } from './inbox.ts';

export interface InboxDraft {
  channelId: Id;
  threadId: Id | null;
  body: string;
  updatedAt: IsoDate;
}

export interface StatePatch {
  read?: boolean;
  done?: boolean;
  snoozedUntil?: IsoDate | null;
}

export function createInboxRepo(db: Queryable) {
  return {
    async states(orgId: Id, userId: Id): Promise<Map<string, InboxItemState>> {
      const rows = await db<
        {
          itemId: string;
          readAt: Date | null;
          doneAt: Date | null;
          snoozedUntil: Date | null;
        }[]
      >`
        SELECT item_id, read_at, done_at, snoozed_until FROM dashboard_inbox_state WHERE user_id = ${userId} AND org_id = ${orgId}`;
      const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
      return new Map(
        rows.map((r) => [
          r.itemId,
          {
            itemId: r.itemId,
            readAt: iso(r.readAt),
            doneAt: iso(r.doneAt),
            snoozedUntil: iso(r.snoozedUntil),
          },
        ]),
      );
    },

    async patch(orgId: Id, userId: Id, items: { id: string; conversationId: string }[], patch: StatePatch, at: Date = new Date()): Promise<void> {
      if (items.length === 0) return;
      const readSet = patch.read !== undefined;
      const doneSet = patch.done !== undefined;
      const snoozeSet = patch.snoozedUntil !== undefined;
      const readAt = patch.read ? at : null;
      const doneAt = patch.done ? at : null;
      const snoozedUntil = patch.snoozedUntil ? new Date(patch.snoozedUntil) : null;
      for (const it of items) {
        await db`
          INSERT INTO dashboard_inbox_state (user_id, org_id, item_id, conversation_id, read_at, done_at, snoozed_until)
          VALUES (${userId}, ${orgId}, ${it.id}, ${it.conversationId}, ${readAt}, ${doneAt}, ${snoozedUntil})
          ON CONFLICT (user_id, org_id, item_id) DO UPDATE SET
            conversation_id = EXCLUDED.conversation_id,
            read_at = CASE WHEN ${readSet} THEN EXCLUDED.read_at ELSE dashboard_inbox_state.read_at END,
            done_at = CASE WHEN ${doneSet} THEN EXCLUDED.done_at ELSE dashboard_inbox_state.done_at END,
            snoozed_until = CASE WHEN ${snoozeSet} THEN EXCLUDED.snoozed_until ELSE dashboard_inbox_state.snoozed_until END,
            updated_at = now()`;
      }
    },

    async prune(): Promise<number> {
      const res = await db`DELETE FROM dashboard_inbox_state WHERE updated_at < now() - interval '60 days'`;
      return res.count;
    },

    async drafts(orgId: Id, userId: Id): Promise<InboxDraft[]> {
      const rows = await db<{ channelId: Id; threadKey: string; body: string; updatedAt: Date }[]>`
        SELECT channel_id, thread_key, body, updated_at FROM dashboard_inbox_drafts
        WHERE user_id = ${userId} AND org_id = ${orgId} ORDER BY updated_at DESC LIMIT 100`;
      return rows.map((r) => ({
        channelId: r.channelId,
        threadId: r.threadKey || null,
        body: r.body,
        updatedAt: new Date(r.updatedAt).toISOString(),
      }));
    },

    async draft(orgId: Id, userId: Id, channelId: Id, threadId: Id | null): Promise<InboxDraft | null> {
      const [r] = await db<{ body: string; updatedAt: Date }[]>`
        SELECT body, updated_at FROM dashboard_inbox_drafts
        WHERE user_id = ${userId} AND org_id = ${orgId} AND channel_id = ${channelId} AND thread_key = ${threadId ?? ''}`;
      return r
        ? {
            channelId,
            threadId,
            body: r.body,
            updatedAt: new Date(r.updatedAt).toISOString(),
          }
        : null;
    },

    async saveDraft(orgId: Id, userId: Id, channelId: Id, threadId: Id | null, body: string): Promise<InboxDraft | null> {
      if (!body.trim()) {
        await db`DELETE FROM dashboard_inbox_drafts WHERE user_id = ${userId} AND org_id = ${orgId} AND channel_id = ${channelId} AND thread_key = ${threadId ?? ''}`;
        return null;
      }
      const [r] = await db<{ updatedAt: Date }[]>`
        INSERT INTO dashboard_inbox_drafts (user_id, org_id, channel_id, thread_key, body)
        VALUES (${userId}, ${orgId}, ${channelId}, ${threadId ?? ''}, ${body})
        ON CONFLICT (user_id, org_id, channel_id, thread_key) DO UPDATE SET body = EXCLUDED.body, updated_at = now()
        RETURNING updated_at`;
      return {
        channelId,
        threadId,
        body,
        updatedAt: new Date(r!.updatedAt).toISOString(),
      };
    },
  };
}

export type InboxRepo = ReturnType<typeof createInboxRepo>;
