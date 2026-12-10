import { Gauge } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { DeviceWaitNotice, HandoffButton } from '@/shell';
import type { NameLookup } from '../../format';
import type { ChatMessage } from '../../types';
import { chatComponentMessages } from '../messages';

const { t: tr } = chatComponentMessages;

export function messagePayerId(m: Pick<ChatMessage, 'author' | 'metadata'>): Id | null {
  if (m.author.kind !== 'agent') return null;
  const md = m.metadata ?? {};
  for (const key of ['payerId', 'executorId'] as const) {
    const v = md[key];
    if (typeof v === 'string' && v) return v;
  }
  return null;
}

export function PayerLabel({ payerId, lookup }: { payerId: Id; lookup: NameLookup }) {
  return (
    <span className="min-w-0 truncate text-xs text-subtle" title={tr('message.payerTitle')}>
      {tr('message.payerOther', { name: lookup.userName(payerId) })}
    </span>
  );
}

export function PayerBlocked({ m, payerId, lookup, me }: { m: ChatMessage; payerId: Id | null; lookup: NameLookup; me: Id }) {
  const reason = m.metadata?.['payerBlocked'];
  const runId = m.metadata?.['runId'];
  if ((reason !== 'limit' && reason !== 'no_account' && reason !== 'no_runner') || typeof runId !== 'string') return null;
  const mine = payerId === me;
  const handoff = mine ? (
    <HandoffButton size="sm" variant="outline" target={{ kind: 'run', id: runId, title: tr('message.handoffTitle', { name: lookup.actorName(m.author) }) }} agentId={m.author.id ?? null} />
  ) : null;
  if (reason === 'no_runner')
    return (
      <DeviceWaitNotice state="blocked" compact noDevice={mine} actions={handoff} className="mt-1.5 max-w-2xl" data-testid="chat-no-device">
        {mine ? tr('message.noRunnerMine') : tr('message.noRunnerOther', { name: payerId ? lookup.userName(payerId) : tr('message.unknownPerson') })}
      </DeviceWaitNotice>
    );
  const what = reason === 'limit' ? tr('message.limitExhausted') : tr('message.noAccount');
  const text = mine ? tr('message.blockedMine', { what }) : tr('message.blockedOther', { name: payerId ? lookup.userName(payerId) : tr('message.unknownPerson'), what });
  return (
    <div className="card-quiet mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
      <Gauge className="size-4 shrink-0 text-warning" aria-hidden />
      <span className="min-w-0 flex-1 text-fg">{text}</span>
      {handoff}
    </div>
  );
}
