import type { ChainBrake, Id, LimitPause } from '@hive/contracts';
import type { ChatMessageSlotProps, NoticeSlotProps } from '@/shell';
import { guardMessages } from './guard.messages';
import { NoticeFlowBudget } from './flow-budget';
import { useChainBrake, useChannelChainBrakes, useChannelLimitPauses, useLimitPause, useRunLimitPause } from './limit-guard';
import { LimitPauseCard } from './limit-pause-card';
import { ChainBrakeCard, latestPendingBrakes } from './chain-brake-card';

const { t } = guardMessages;

export function limitCardsFor(
  m: Pick<ChatMessageSlotProps, 'messageId' | 'author' | 'metadata'>,
  pauses: readonly LimitPause[],
  brakes: readonly ChainBrake[],
): { pauses: LimitPause[]; brakes: ChainBrake[] } {
  if (m.author.kind !== 'agent') return { pauses: [], brakes: [] };
  const runId = m.metadata['runId'];
  return {
    pauses: typeof runId === 'string' ? pauses.filter((p) => p.runId === runId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : [],
    brakes: brakes.filter((b) => b.triggerMessageId === m.messageId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  };
}

export function ChatLimitCards(props: ChatMessageSlotProps) {
  if (props.author.kind !== 'agent') return null;
  return <ChatLimitCardsFor {...props} />;
}

function ChatLimitCardsFor(props: ChatMessageSlotProps) {
  const pausesQ = useChannelLimitPauses(props.channelId);
  const brakesQ = useChannelChainBrakes(props.channelId);
  const { pauses, brakes } = limitCardsFor(props, pausesQ.data ?? [], brakesQ.data ?? []);
  if (!pauses.length && !brakes.length) return null;
  const latest = latestPendingBrakes(brakesQ.data ?? []);
  return (
    <div className="mt-1.5 max-w-2xl space-y-1.5">
      {pauses.map((p) => (
        <LimitPauseCard key={p.id} pause={p} inChat />
      ))}
      {brakes.map((b) => (
        <ChainBrakeCard key={b.id} brake={b} inChat superseded={!latest.has(b.id)} />
      ))}
    </div>
  );
}

export function limitNoticeRef(notice: Pick<NoticeSlotProps['notice'], 'kind' | 'link'>): { kind: 'pause' | 'brake' | 'flow'; id: string } | null {
  if ((notice.kind !== 'approval' && notice.kind !== 'decision') || !notice.link) return null;
  const pause = /[?&]limitPause=([0-9a-f-]{36})/i.exec(notice.link);
  if (pause) return { kind: 'pause', id: pause[1]! };
  const brake = /[?&]chainBrake=([0-9a-f-]{36})/i.exec(notice.link);
  if (brake) return { kind: 'brake', id: brake[1]! };
  const flow = /[?&]flowBudget=([0-9a-f-]{36})/i.exec(notice.link);
  return flow ? { kind: 'flow', id: flow[1]! } : null;
}

export function LimitNoticeActions({ notice, onResolved }: NoticeSlotProps) {
  const ref = limitNoticeRef(notice);
  if (!ref) return null;
  if (ref.kind === 'flow') return <NoticeFlowBudget flowId={ref.id} onResolved={onResolved} />;
  return ref.kind === 'pause' ? <NoticePause id={ref.id} onResolved={onResolved} /> : <NoticeBrake id={ref.id} onResolved={onResolved} />;
}

function NoticePause({ id, onResolved }: { id: Id; onResolved: () => void }) {
  const q = useLimitPause(id);
  if (!q.data) return null;
  if (q.data.status !== 'pending' && q.data.status !== 'scheduled') return <p className="text-sm text-muted">{t('pause.notWaiting')}</p>;
  return (
    <div data-notice-replaces-body>
      <LimitPauseCard pause={q.data} inChat onDecided={onResolved} />
    </div>
  );
}

function NoticeBrake({ id, onResolved }: { id: Id; onResolved: () => void }) {
  const q = useChainBrake(id);
  if (!q.data) return null;
  if (q.data.status !== 'pending') return <p className="text-sm text-muted">{t('chain.notWaiting')}</p>;
  return (
    <div data-notice-replaces-body>
      <ChainBrakeCard brake={q.data} inChat onDecided={onResolved} />
    </div>
  );
}

export function RunLimitPause({ runId, blocked, className }: { runId: Id; blocked: boolean; className?: string }) {
  const q = useRunLimitPause(runId, blocked);
  if (!blocked || !q.data || (q.data.status !== 'pending' && q.data.status !== 'scheduled')) return null;
  return (
    <div className={className}>
      <LimitPauseCard pause={q.data} />
    </div>
  );
}
