import { choiceAnswerText, choicesExpired, messageChoices, type Id, type IsoDate, type OpenQuestion } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import { previewText, stripMentionMarkup } from './mentions.ts';

/**
 * U5: questions agents asked a person in the chat — choice cards (`ask_choices`) addressed to them
 * and agent messages to them that end a sentence with „?”. Only conversations `viewerId` can read
 * are searched (public channels of the org and channels / DMs they are a member of — the same rule
 * as `Chat.access`), so nobody learns what was asked in someone else's DM.
 */

export type ChatQuestion = Omit<OpenQuestion, 'agentName' | 'kind'> & { kind: 'choice' | 'message' };

const MAX_QUESTION = 200;
const MAX_ANSWER = 160;

/**
 * The question of an agent message: the last sentence ending with „?” outside code (null when the
 * message asks nothing). URLs with a query string (`?x=1`) are not questions.
 */
export function questionOf(body: string): string | null {
  const text = stripMentionMarkup(body)
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .replace(/`[^`\n]*`/g, (m) => m.replace(/\?/g, ''))
    .replace(/https?:\/\/\S+/g, '');
  let found: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/[*_~>#]/g, '')
      .trim();
    if (!/\?(?=\s|$|["”)»])/.test(line)) continue;
    // the sentence that holds the last „?” of the line
    const upTo = line.slice(0, line.lastIndexOf('?') + 1);
    const start = Math.max(upTo.lastIndexOf('. '), upTo.lastIndexOf('! '));
    found = (start >= 0 && upTo.length - start > 12 ? upTo.slice(start + 2) : upTo).trim();
  }
  if (!found) return null;
  return found.length > MAX_QUESTION ? `${found.slice(0, MAX_QUESTION - 1)}…` : found;
}

interface Row {
  id: Id;
  channelId: Id;
  channelKind: string;
  channelName: string;
  authorId: Id;
  body: string;
  metadata: Record<string, unknown>;
  createdAt: IsoDate;
  replyBody: string | null;
  replyAt: IsoDate | null;
}

export async function agentQuestionsFor(db: Queryable, input: { orgId: Id; personId: Id; viewerId: Id; since: Date; answeredSince: Date; limit: number; now?: Date }): Promise<ChatQuestion[]> {
  const rows = await db<Row[]>`
    SELECT m.id, m.channel_id, c.kind AS channel_kind, c.name AS channel_name, m.author_id, m.body, m.metadata, m.created_at,
           r.body AS reply_body, r.created_at AS reply_at
    FROM chat_messages m
    JOIN chat_channels c ON c.id = m.channel_id
    LEFT JOIN LATERAL (
      SELECT r.body, r.created_at FROM chat_messages r
      WHERE r.channel_id = m.channel_id AND r.author_kind = 'user' AND r.author_id = ${input.personId}
        AND r.deleted_at IS NULL AND r.created_at > m.created_at
        AND (r.thread_id IS NOT DISTINCT FROM m.thread_id OR r.thread_id = m.id)
        AND r.conversation_id IS NOT DISTINCT FROM m.conversation_id
      ORDER BY r.created_at LIMIT 1
    ) r ON true
    WHERE m.org_id = ${input.orgId} AND c.org_id = ${input.orgId}
      AND m.author_kind = 'agent' AND m.deleted_at IS NULL AND m.created_at >= ${input.since}
      AND coalesce(m.metadata->>'streaming', 'false') <> 'true'
      AND (
        m.metadata->'choices'->>'addressedTo' = ${input.personId}
        OR (NOT (m.metadata ? 'choices') AND position('?' in m.body) > 0
            AND ((m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', ${input.personId}::text))
                  AND NOT m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', ${input.personId}::text, 'auto', true)))
                 OR m.metadata->>'actingUserId' = ${input.personId}))
      )
      -- privacy: only conversations the viewer can read (Chat.access) — and the person too
      -- (a question in a conversation they are not in was not asked to them)
      AND (c.kind = 'public' OR (
        EXISTS (SELECT 1 FROM chat_channel_members cm
                WHERE cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = ${input.viewerId})
        AND EXISTS (SELECT 1 FROM chat_channel_members cm
                    WHERE cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = ${input.personId})))
    ORDER BY m.created_at DESC
    LIMIT 200`;

  const now = input.now ?? new Date();
  const out: ChatQuestion[] = [];
  for (const r of rows) {
    const where = r.channelKind === 'dm' || r.channelKind === 'group_dm' ? 'wiadomość prywatna' : `#${r.channelName}`;
    const base = { agentId: r.authorId, askedAt: r.createdAt, where, channelId: r.channelId, private: r.channelKind !== 'public' };
    const choices = messageChoices(r.metadata);
    if (choices) {
      if (choices.answer) {
        if (new Date(choices.answer.answeredAt) < input.answeredSince) continue;
        const answer = choiceAnswerText(choices, choices.answer.keys, choices.answer.other).replace(/\n/g, '; ');
        out.push({ ...base, kind: 'choice', question: choices.question, answered: true, answer: clip(answer), answeredAt: choices.answer.answeredAt });
      } else if (!choicesExpired(choices, now)) {
        out.push({ ...base, kind: 'choice', question: choices.question, answered: false, answer: null, answeredAt: null });
      }
    } else {
      const question = questionOf(r.body);
      if (!question) continue;
      if (r.replyAt && new Date(r.replyAt) < input.answeredSince) continue;
      out.push({
        ...base,
        kind: 'message',
        question,
        answered: Boolean(r.replyAt),
        answer: r.replyBody !== null ? clip(previewText(r.replyBody, MAX_ANSWER)) : null,
        answeredAt: r.replyAt,
      });
    }
    if (out.length >= input.limit) break;
  }
  return out;
}

function clip(s: string): string {
  return s.length > MAX_ANSWER ? `${s.slice(0, MAX_ANSWER - 1)}…` : s;
}
