import { useState } from 'react';
import { CircleCheck, CircleSlash, Forward, Play, Timer, X } from 'lucide-react';
import { LIMIT_PAUSE_PERCENT, type Id, type LimitPause, type LimitPauseAction, errorMessage } from '@hive/contracts';
import { HandoffDialog, lazyRecord, useSession } from '@/shell';
import { AgentStateCard, Badge, Button, formatRenewsAt, formatRenewsIn, toast } from '@/ui';
import { relativeTime } from './format';
import { guardMessages } from './guard.messages';
import { FlowBudgetPauseCard } from './flow-budget';
import { useDecidePause } from './limit-guard';
import { useCanDecidePause, useMinute } from './use-limit-cards';

const { t } = guardMessages;

const PAUSE_DONE: Readonly<Record<LimitPauseAction, string>> = lazyRecord(['continue', 'after_reset', 'handed_off', 'cancel'], (a) => t(`pause.done.${a}`));

const PAUSE_OUTCOME: Partial<Record<LimitPause['status'], { icon: typeof CircleCheck; text: string }>> = {
  continued: {
    icon: Play,
    get text() {
      return t('pause.outcome.continued');
    },
  },
  resumed: {
    icon: Play,
    get text() {
      return t('pause.outcome.resumed');
    },
  },
  handed_off: {
    icon: Forward,
    get text() {
      return t('pause.outcome.handed_off');
    },
  },
  cancelled: {
    icon: CircleSlash,
    get text() {
      return t('pause.outcome.cancelled');
    },
  },
};

const RESTART_OUTCOME: Partial<Record<LimitPause['status'], { icon: typeof CircleCheck; text: string }>> = {
  continued: {
    icon: Play,
    get text() {
      return t('restart.outcome.continued');
    },
  },
  cancelled: {
    icon: CircleSlash,
    get text() {
      return t('restart.outcome.cancelled');
    },
  },
};

export function pauseLimitLine(pause: Pick<LimitPause, 'usedPercent' | 'resetsAt' | 'windowLabel'>, now = Date.now()): string {
  const used = Math.min(100, Math.max(0, pause.usedPercent));
  const at = formatRenewsAt(pause.resetsAt, now);
  const inText = formatRenewsIn(pause.resetsAt, now);
  return [
    t('pause.used', { window: pause.windowLabel, used }),
    at ? `${t('pause.renews', { at })}${inText ? t('pause.renewsIn', { in: inText.replace(/^(odnowi się|renews) /, '') }) : ''}` : t('pause.renewsUnknown'),
  ].join(' · ');
}

export function LimitPauseCard(props: { pause: LimitPause; inChat?: boolean; onDecided?: () => void }) {
  return props.pause.reason === 'flow_budget' ? <FlowBudgetPauseCard {...props} /> : <WindowPauseCard {...props} />;
}

function WindowPauseCard({ pause, inChat = false, onDecided }: { pause: LimitPause; inChat?: boolean; onDecided?: () => void }) {
  const { user } = useSession();
  const decide = useDecidePause();
  const canDecide = useCanDecidePause(pause);
  const paysHere = pause.payerId === user.id;
  const [handoff, setHandoff] = useState(false);
  const now = useMinute();
  const restart = pause.reason === 'restart';
  const outcome = (restart ? RESTART_OUTCOME : PAUSE_OUTCOME)[pause.status];

  if (outcome) {
    const Icon = outcome.icon;
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span>
          {pause.agentName}: {outcome.text}
          {pause.decidedAt ? ` · ${relativeTime(pause.decidedAt)}` : ''}
        </span>
      </p>
    );
  }

  const run = (action: LimitPauseAction, handoffId?: Id) =>
    decide.mutate(
      { id: pause.id, action, ...(handoffId ? { handoffId } : {}) },
      {
        onSuccess: () => {
          toast.success(restart && action === 'continue' ? t('restart.continued') : restart && action === 'cancel' ? t('restart.cancelled') : PAUSE_DONE[action]);
          onDecided?.();
        },
        onError: (err) => toast.error(t('decisionFailed'), { description: errorMessage(err) }),
      },
    );
  const scheduled = pause.status === 'scheduled';
  const whose = pause.payerId === user.id ? t('pause.yourLimit') : t('pause.limitOf', { name: pause.payerName ?? t('pause.executor') });
  const busy = decide.isPending;
  const pending = decide.variables?.action ?? null;

  if (restart) return <RestartPause pause={pause} inChat={inChat} canDecide={canDecide} paysHere={paysHere} busy={busy} pending={pending} onDecide={run} />;

  return (
    <>
      <AgentStateCard
        role="region"
        compact={inChat}
        label={t('pause.label', { agent: pause.agentName, percent: LIMIT_PAUSE_PERCENT })}
        context={t('pause.stopped', { agent: pause.agentName, when: relativeTime(pause.createdAt) })}
        chip={
          scheduled ? (
            <Badge tone="info">
              <Timer aria-hidden /> {t('pause.resumes', { when: formatRenewsAt(pause.resumeAt, now) || t('pause.afterRenewal') })}
            </Badge>
          ) : (
            <Badge tone="waiting">{paysHere ? t('waitingForYou') : t('waiting')}</Badge>
          )
        }
        title={t('pause.title', { percent: LIMIT_PAUSE_PERCENT })}
        meter={{ label: whose, detail: pauseLimitLine(pause, now), percent: pause.usedPercent, tone: 'honey' }}
        actions={canDecide && <WindowPauseActions pause={pause} paysHere={paysHere} scheduled={scheduled} busy={busy} pending={pending} onDecide={run} onHandoff={() => setHandoff(true)} />}
        footer={!paysHere && <p className="text-xs text-muted">{t('pause.decides', { payer: pause.payerName ?? t('pause.payerFallback') })}</p>}
      >
        {scheduled ? t('pause.scheduled') : t('pause.nothingLost')}
      </AgentStateCard>
      {handoff && <HandoffDialog target={{ kind: 'run', id: pause.runId, title: pause.title }} onSent={(h) => run('handed_off', h.id)} onClose={() => setHandoff(false)} />}
    </>
  );
}

interface WindowPauseActionsProps {
  pause: LimitPause;
  paysHere: boolean;
  scheduled: boolean;
  busy: boolean;
  pending: LimitPauseAction | null;
  onDecide: (action: LimitPauseAction) => void;
  onHandoff: () => void;
}

function WindowPauseActions({ pause, paysHere, scheduled, busy, pending, onDecide, onHandoff }: WindowPauseActionsProps) {
  const left = Math.max(0, 100 - pause.usedPercent);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {paysHere && (
        <Button
          size="sm"
          variant="primary"
          icon={<Play className="size-4" />}
          loading={busy && pending === 'continue'}
          disabled={busy}
          title={t('pause.useRest', { left })}
          onClick={() => onDecide('continue')}
        >
          {t('pause.continueNow')}
        </Button>
      )}
      {!scheduled && (
        <Button size="sm" variant="outline" icon={<Forward className="size-4" />} disabled={busy} onClick={onHandoff}>
          {t('pause.handoff')}
        </Button>
      )}
      {paysHere && !scheduled && (
        <Button size="sm" variant="ghost" icon={<Timer className="size-4" />} loading={busy && pending === 'after_reset'} disabled={busy} onClick={() => onDecide('after_reset')}>
          {t('pause.resumeAfter')}
        </Button>
      )}
      <Button size="sm" variant="ghost" icon={<X className="size-4" />} loading={busy && pending === 'cancel'} disabled={busy} onClick={() => onDecide('cancel')}>
        {t('cancel')}
      </Button>
    </div>
  );
}

function RestartPause({
  pause,
  inChat,
  canDecide,
  paysHere,
  busy,
  pending,
  onDecide,
}: {
  pause: LimitPause;
  inChat: boolean;
  canDecide: boolean;
  paysHere: boolean;
  busy: boolean;
  pending: LimitPauseAction | null;
  onDecide: (action: LimitPauseAction) => void;
}) {
  return (
    <AgentStateCard
      role="region"
      compact={inChat}
      label={t('restart.label', { agent: pause.agentName })}
      context={`${pause.agentName} · ${relativeTime(pause.createdAt)}`}
      chip={<Badge tone="waiting">{paysHere ? t('waitingForYou') : t('waiting')}</Badge>}
      title={t('restart.title')}
      actions={
        canDecide && (
          <>
            {paysHere && (
              <Button size="sm" variant="primary" icon={<Play className="size-4" />} loading={busy && pending === 'continue'} disabled={busy} onClick={() => onDecide('continue')}>
                {t('continue')}
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={<X className="size-4" />} loading={busy && pending === 'cancel'} disabled={busy} onClick={() => onDecide('cancel')}>
              {t('cancel')}
            </Button>
          </>
        )
      }
      footer={!paysHere && <p className="text-xs text-muted">{t('restart.decides', { payer: pause.payerName ?? t('pause.payerFallback') })}</p>}
    >
      {t('restart.description')}
    </AgentStateCard>
  );
}
