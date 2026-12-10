import { chatSearchFilters, isEmptyChatSearch, type ChannelKind, type ChatSearchParams, type Id } from '@hive/contracts';
import type { SearchHit } from '../types.ts';
import type { ChatDeps } from './access.ts';
import { MESSAGE_COLS, TAB_READ_JOIN, TAB_READ_SQL, bindDeps, toMessage, type MessageRow } from './core.ts';

async function search(
  d: ChatDeps,
  userId: Id,
  orgId: Id,
  query: string,
  opts: { channelId?: Id; limit?: number; filters?: Omit<ChatSearchParams, 'q' | 'limit' | 'channelId'> } = {},
): Promise<SearchHit[]> {
  const f = chatSearchFilters({ ...(opts.filters ?? {}), q: query.slice(0, 300), ...(opts.channelId ? { channelId: opts.channelId } : {}) }, d.self.now());
  if (isEmptyChatSearch(f)) return [];
  if (f.after && f.before && f.after >= f.before) return [];
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const params: unknown[] = [userId, orgId, limit];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };

  const positive: string[] = [];
  const prefix = f.terms.length ? prefixTsQuery(f.terms.join(' ')) : null;
  if (prefix) positive.push(`to_tsquery('hive', ${p(prefix)}::text)`);
  for (const ph of f.phrases.slice(0, 6)) positive.push(`phraseto_tsquery('hive', ${p(ph)}::text)`);
  const negative = f.excludes.slice(0, 8).map((ex) => `!! phraseto_tsquery('hive', ${p(ex)}::text)`);
  const hasText = positive.length > 0;
  const tsq = [...positive, ...negative].join(' && ');

  const where: string[] = ['m.org_id = $2::uuid', 'm.deleted_at IS NULL', "(c.kind = 'public' OR cm.member_id IS NOT NULL)"];
  if (tsq) where.push(hasText ? '(m.search @@ q.tsq OR fa.ids IS NOT NULL)' : 'm.search @@ q.tsq');
  if (f.channelIds.length) where.push(`m.channel_id = ANY(${p(f.channelIds)}::uuid[])`);
  if (f.from.length) {
    const users = f.from.filter((a) => a.kind === 'user').map((a) => a.id);
    const agents = f.from.filter((a) => a.kind === 'agent').map((a) => a.id);
    const or: string[] = [];
    if (users.length) or.push(`(m.author_kind = 'user' AND m.author_id = ANY(${p(users)}::uuid[]))`);
    if (agents.length) or.push(`(m.author_kind = 'agent' AND m.author_id = ANY(${p(agents)}::uuid[]))`);
    where.push(`(${or.join(' OR ')})`);
  }
  if (f.after) where.push(`m.created_at >= ${p(f.after.toISOString())}::timestamptz`);
  if (f.before) where.push(`m.created_at < ${p(f.before.toISOString())}::timestamptz`);
  for (const h of f.has) {
    if (h === 'link') where.push(`m.body ~* 'https?://'`);
    else if (h === 'wzmianka') where.push(`m.mentions <> '[]'::jsonb`);
    else if (h === 'zadanie') where.push(`EXISTS (SELECT 1 FROM chat_messages t WHERE t.thread_id = m.id AND (t.metadata ->> 'kind') = 'task_created' AND t.deleted_at IS NULL)`);
    else where.push(`EXISTS (SELECT 1 FROM chat_attachments a WHERE a.message_id = m.id AND a.deleted_at IS NULL${h === 'obraz' ? ` AND a.mime_type LIKE 'image/%'` : ''})`);
  }
  let tabJoin = '';
  for (const i of f.is) {
    if (i === 'wątek') where.push('(m.thread_id IS NOT NULL OR m.reply_count > 0)');
    else {
      tabJoin = TAB_READ_JOIN;
      where.push(`cm.member_id IS NOT NULL AND (m.thread_id IS NULL OR m.also_sent_to_channel) AND ${TAB_READ_SQL} AND NOT (m.author_kind = 'user' AND m.author_id = $1::uuid)`);
    }
  }

  const rows = await d.ctx.db.unsafe<(MessageRow & { cName: string; cKind: ChannelKind; snippet: string; rank: number; matchedAttachmentIds: Id[] })[]>(
    `${tsq ? `WITH q AS (SELECT ${tsq} AS tsq)` : ''}
       SELECT ${MESSAGE_COLS}, c.name AS c_name, c.kind AS c_kind,
              ${hasText ? `ts_headline('hive', m.body, q.tsq, 'StartSel=<mark>, StopSel=</mark>, MaxFragments=2, MaxWords=24, MinWords=8')` : 'left(m.body, 280)'} AS snippet,
              ${hasText ? 'ts_rank(m.search, q.tsq) + coalesce(fa.rank, 0)' : '0'} AS rank,
              ${hasText ? `coalesce(fa.ids, '[]'::jsonb)` : `'[]'::jsonb`} AS matched_attachment_ids
       FROM chat_messages m
       JOIN chat_channels c ON c.id = m.channel_id
       LEFT JOIN chat_channel_members cm ON cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $1::uuid
       ${tabJoin}
       ${tsq ? 'CROSS JOIN q' : ''}
       ${
         hasText
           ? `LEFT JOIN LATERAL (
         SELECT jsonb_agg(a.id ORDER BY a.position) AS ids, max(ts_rank(a.search, q.tsq)) AS rank
         FROM chat_attachments a WHERE a.message_id = m.id AND a.deleted_at IS NULL AND a.search @@ q.tsq
       ) fa ON true`
           : ''
       }
       WHERE ${where.join(' AND ')}
       ORDER BY ${hasText ? 'rank DESC, ' : ''}m.created_at DESC
       LIMIT $3`,
    params as never[],
  );
  return rows.map((r) => ({
    message: toMessage(r),
    channel: { id: r.channelId, name: r.cName, kind: r.cKind },
    snippet: stripMarkupInSnippet(r.snippet),
    rank: Number(r.rank),
    matchedAttachmentIds: r.matchedAttachmentIds ?? [],
  }));
}

export function prefixTsQuery(q: string): string | null {
  if (/["]|\bOR\b|(^|\s)-\S/.test(q)) return null;
  const words = q
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}_]/gu, ''))
    .filter(Boolean)
    .slice(0, 12);
  return words.length ? words.map((w) => `${w}:*`).join(' & ') : null;
}

function stripMarkupInSnippet(s: string): string {
  return s.replace(/@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi, '@$1');
}

export function createSearch(d: ChatDeps) {
  return bindDeps(d, { search });
}

export type ChatSearch = ReturnType<typeof createSearch>;
