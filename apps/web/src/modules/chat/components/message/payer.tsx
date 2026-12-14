import { Link } from '@tanstack/react-router';
import type { Id } from '@hive/contracts';
import { DeviceWaitNotice, HandoffButton } from '@/shell';
import { AgentStateCard, Badge, Button } from '@/ui';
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
    <span className="min-w-0 truncate" title={tr('message.payerTitle')}>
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
    <HandoffButton
      size="sm"
      variant={reason === 'limit' ? 'primary' : 'secondary'}
      target={{ kind: 'run', id: runId, title: tr('message.handoffTitle', { name: lookup.actorName(m.author) }) }}
      agentId={m.author.id ?? null}
    />
  ) : null;
  if (reason === 'no_runner')
    return (
      <DeviceWaitNotice state="blocked" compact noDevice={mine} actions={handoff} className="mt-1.5 max-w-2xl" data-testid="chat-no-device">
        {mine ? tr('message.noRunnerMine') : tr('message.noRunnerOther', { name: payerId ? lookup.userName(payerId) : tr('message.unknownPerson') })}
      </DeviceWaitNotice>
    );
  const name = payerId ? lookup.userName(payerId) : tr('message.unknownPerson');
  const limit = reason === 'limit';
  const title = mine ? tr(limit ? 'message.limitTitleMine' : 'message.noAccountTitleMine') : tr(limit ? 'message.limitTitleOther' : 'message.noAccountTitleOther', { name });
  const body = mine ? tr(limit ? 'message.limitBodyMine' : 'message.noAccountBodyMine') : tr('message.blockedBodyOther', { name });
  return (
    <AgentStateCard
      compact
      className="mt-1.5 max-w-2xl"
      data-testid="chat-payer-blocked"
      chip={<Badge tone="danger">{tr('message.didNotStart')}</Badge>}
      title={title}
      actions={
        mine && (
          <>
            {!limit && (
              <Link to="/settings" search={{ tab: 'ai-accounts' } as never}>
                <Button size="sm" variant="primary">
                  {tr('message.connectAccount')}
                </Button>
              </Link>
            )}
            {handoff}
          </>
        )
      }
    >
      {body}
    </AgentStateCard>
  );
}
