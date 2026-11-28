import { CornerDownRight, ListEnd } from 'lucide-react';
import type { Id } from '@hive/contracts';
import type { NameLookup } from '../format';
import type { ChatMessage } from '../types';

export interface SteerMarkData {
  agentId: Id;
  replyId: Id;
  state: 'steered' | 'queued';
}

/**
 * idea F4: a person's message written while the agent was answering — `steered` went into the
 * reply in progress, `queued` waits for the agent's next turn (`metadata.agentSteer`, set by the
 * server; null once the queued turn started).
 */
export function steerMark(m: Pick<ChatMessage, 'author' | 'metadata'>): SteerMarkData | null {
  if (m.author.kind !== 'user') return null;
  const v = m.metadata?.['agentSteer'];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r['agentId'] !== 'string' || typeof r['replyId'] !== 'string') return null;
  if (r['state'] !== 'steered' && r['state'] !== 'queued') return null;
  return { agentId: r['agentId'], replyId: r['replyId'], state: r['state'] };
}

export function SteerMark({ mark, lookup }: { mark: SteerMarkData; lookup: NameLookup }) {
  const agent = lookup.agentName(mark.agentId);
  const steered = mark.state === 'steered';
  return (
    <span
      className="mt-0.5 flex w-fit max-w-full items-center gap-1 text-[11px] text-subtle"
      title={
        steered
          ? `${agent} dostał tę wiadomość w trakcie pracy i uwzględnia ją w odpowiedzi, którą właśnie pisze`
          : `${agent} nie może przyjąć tej wiadomości w trakcie bieżącej odpowiedzi — odpowie na nią zaraz po niej`
      }
    >
      {steered ? <CornerDownRight className="size-3 shrink-0" aria-hidden /> : <ListEnd className="size-3 shrink-0" aria-hidden />}
      <span className="truncate">{steered ? 'dołączono do trwającej odpowiedzi' : 'w kolejce — odpowiedź po bieżącej'}</span>
    </span>
  );
}
