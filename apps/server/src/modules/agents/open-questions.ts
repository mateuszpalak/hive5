import { OPEN_QUESTIONS_ANSWERED_DAYS, OPEN_QUESTIONS_WINDOW_DAYS, type Id, type IsoDate, type OpenQuestion } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';

/**
 * U5: before an agent asks a person something, it should know what other agents already asked them
 * — open questions (last 7 days) and recently answered ones (2 days). Sources: choice cards and „?”
 * messages in the chat (`chat.agentQuestionsFor`) and `request_approval` prompts.
 *
 * Privacy (PLQ-414 / DM privacy): `viewerId` is the acting user of the run that will read the list.
 * Chat questions come only from conversations the viewer can read; an approval counts only when
 * its run's conversation is readable by the viewer, or — for runs without a conversation — when
 * the viewer is the person asked (their own approvals, as in the Skrzynka).
 *
 * The list is read in a conversation too (`runChannelId`): when that conversation has other people
 * than the viewer (a channel, a DM with a colleague), questions from DMs and private channels stay
 * out — except those asked in that very conversation — so the agent cannot repeat the viewer's
 * private exchanges where others read along.
 */

const DAY = 24 * 60 * 60 * 1000;
export const MAX_OPEN_QUESTIONS = 12;

interface ApprovalRow {
  agentId: Id;
  title: string;
  status: 'pending' | 'approved' | 'rejected';
  comment: string | null;
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
  channelId: string | null;
}

export async function listOpenQuestions(
  ctx: Pick<ModuleContext, 'db' | 'services' | 'log'>,
  input: { orgId: Id; personId: Id; viewerId: Id; runChannelId?: Id | null; limit?: number; now?: Date },
): Promise<OpenQuestion[]> {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - OPEN_QUESTIONS_WINDOW_DAYS * DAY);
  const answeredSince = new Date(now.getTime() - OPEN_QUESTIONS_ANSWERED_DAYS * DAY);
  const limit = input.limit ?? MAX_OPEN_QUESTIONS;
  const chat = ctx.services.optional('chat');

  const [chatQuestions, approvals, agents] = await Promise.all([
    chat?.agentQuestionsFor
      ? chat.agentQuestionsFor({ orgId: input.orgId, personId: input.personId, viewerId: input.viewerId, since, answeredSince, limit: limit * 2 }).catch((err: unknown) => {
          ctx.log.warn({ err }, 'open questions: chat unavailable');
          return [];
        })
      : Promise.resolve([]),
    ctx.db<ApprovalRow[]>`
      SELECT a.agent_id, a.title, a.status, a.comment, a.created_at, a.decided_at, r.context->>'channelId' AS channel_id
      FROM agent_approvals a JOIN agent_runs r ON r.id = a.run_id
      WHERE a.org_id = ${input.orgId} AND a.acting_user_id = ${input.personId} AND a.kind = 'request'
        AND a.created_at >= ${since}
        AND (a.status = 'pending' OR (a.status IN ('approved', 'rejected') AND a.decided_at >= ${answeredSince}))
      ORDER BY a.created_at DESC
      LIMIT ${limit * 2}`,
    ctx.db<{ id: Id; name: string }[]>`SELECT id, name FROM agents WHERE org_id = ${input.orgId}`,
  ]);

  const names = new Map(agents.map((a) => [a.id, a.name]));
  type Access = { ok: boolean; where: string | null; private: boolean };
  const readable = new Map<string, Access>();
  const channelAccess = async (channelId: string): Promise<Access> => {
    const hit = readable.get(channelId);
    if (hit) return hit;
    let res: Access = { ok: false, where: null, private: true };
    if (chat) {
      const ok = await chat.canRead(input.viewerId, channelId).catch(() => false);
      const channel = ok ? await chat.getChannel(channelId).catch(() => null) : null;
      res = {
        ok: ok && channel?.orgId === input.orgId,
        where: channel ? (channel.kind === 'dm' || channel.kind === 'group_dm' ? 'wiadomość prywatna' : `#${channel.name}`) : null,
        private: channel?.kind !== 'public',
      };
    }
    readable.set(channelId, res);
    return res;
  };
  // who else reads the conversation the list is used in
  // (anyone in the org may open a public channel; a private one or a DM counts its people)
  const runChannel = input.runChannelId && chat ? await chat.getChannel(input.runChannelId).catch(() => null) : null;
  const sharedRun = runChannel
    ? runChannel.kind === 'public' || (await chat!.getChannelUserIds(runChannel.id).catch(() => [] as Id[])).some((u) => u !== input.viewerId)
    : false;
  const shareable = (q: Pick<OpenQuestion, 'private' | 'channelId'>): boolean => !sharedRun || q.private === false || (q.channelId !== null && q.channelId === input.runChannelId);

  const out: OpenQuestion[] = chatQuestions.map((q) => ({ ...q, agentName: names.get(q.agentId) ?? 'Agent' }));
  let isPrivate: boolean | null = null;
  for (const a of approvals) {
    let where: string | null = null;
    isPrivate = null;
    if (a.channelId) {
      const access = await channelAccess(a.channelId);
      if (!access.ok) continue;
      where = access.where;
      isPrivate = access.private;
    } else if (input.viewerId !== input.personId) {
      continue;
    }
    const decided = a.status !== 'pending';
    const decision = a.status === 'approved' ? 'zaakceptowano' : 'odrzucono';
    out.push({
      kind: 'approval',
      agentId: a.agentId,
      agentName: names.get(a.agentId) ?? 'Agent',
      question: a.title,
      askedAt: a.createdAt,
      answered: decided,
      answer: decided ? `${decision}${a.comment?.trim() ? `: ${clip(a.comment.trim())}` : ''}` : null,
      answeredAt: a.decidedAt,
      where,
      channelId: a.channelId,
      private: isPrivate,
    });
  }
  // open ones first, then the newest
  const kept = out.filter(shareable);
  kept.sort((x, y) => Number(x.answered) - Number(y.answered) || toTime(y.askedAt) - toTime(x.askedAt));
  return kept.slice(0, limit);
}

const toTime = (iso: IsoDate | Date): number => new Date(iso).getTime();

function clip(s: string, max = 120): string {
  const one = s.replace(/\s+/g, ' ');
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** „2 godz. temu”, „wczoraj”, „3 dni temu” — the prompt reads relative times better than ISO */
export function agoText(iso: IsoDate, now: Date = new Date()): string {
  const min = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (min < 1) return 'przed chwilą';
  if (min < 60) return `${min} min temu`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} godz. temu`;
  const d = Math.round(h / 24);
  return d === 1 ? 'wczoraj' : `${d} dni temu`;
}

/** Compact list for the run prompt (one line per question). */
export function openQuestionsText(questions: OpenQuestion[], opts: { selfAgentId: Id; now?: Date }): string {
  const KIND: Record<OpenQuestion['kind'], string> = { choice: 'karta wyboru', approval: 'prośba o akceptację', message: 'wiadomość' };
  return questions
    .map((q) => {
      const who = q.agentId === opts.selfAgentId ? `${q.agentName} (Ty)` : q.agentName;
      const head = `${who}, ${agoText(q.askedAt, opts.now)}${q.where ? `, ${q.where}` : ''} (${KIND[q.kind]}): „${q.question.replace(/\s+/g, ' ')}”`;
      return `- ${head} — ${q.answered ? `odpowiedź: ${q.answer ?? 'tak'}` : 'bez odpowiedzi'}`;
    })
    .join('\n');
}
