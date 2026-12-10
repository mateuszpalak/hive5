import { useState } from 'react';
import { CircleCheck, CircleSlash, Forward, PauseCircle, Play, RotateCcw, Timer, X } from 'lucide-react';
import { LIMIT_PAUSE_PERCENT, type Id, type LimitPause, type LimitPauseAction } from '@hive/contracts';
import { HandoffDialog, lazyRecord, useSession } from '@/shell';
import { Badge, Button, cn, formatRenewsAt, formatRenewsIn, toast } from '@/ui';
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
  const left = Math.max(0, 100 - pause.usedPercent);
  const at = formatRenewsAt(pause.resetsAt, now);
  const inText = formatRenewsIn(pause.resetsAt, now);
  return [
    t('pause.left', { window: pause.windowLabel, left }),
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
        onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
      },
    );
  const scheduled = pause.status === 'scheduled';
  const whose = pause.payerId === user.id ? t('pause.yourLimit') : t('pause.limitOf', { name: pause.payerName ?? t('pause.executor') });
  const busy = decide.isPending;
  const pending = decide.variables?.action ?? null;

  if (restart) return <RestartPause pause={pause} inChat={inChat} canDecide={canDecide} busy={busy} pending={pending} onDecide={run} />;

  return (
    <section aria-label={t('pause.label', { agent: pause.agentName, percent: LIMIT_PAUSE_PERCENT })} className={cn('card-quiet', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <span className="card-quiet-icon" aria-hidden>
          <PauseCircle />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">{t('pause.stopped', { agent: pause.agentName, when: relativeTime(pause.createdAt) })}</p>
            <p className="font-medium text-fg">{t('pause.title', { percent: LIMIT_PAUSE_PERCENT })}</p>
            <p className="text-sm text-muted">
              {whose} · <span className="tabular-nums">{pauseLimitLine(pause, now)}</span>
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {scheduled ? (
                <Badge tone="info">
                  <Timer aria-hidden /> {t('pause.resumes', { when: formatRenewsAt(pause.resumeAt, now) || t('pause.afterRenewal') })}
                </Badge>
              ) : (
                <Badge tone="waiting">{canDecide ? t('waitingForYou') : t('waiting')}</Badge>
              )}
            </div>
          </div>
          <p className="text-sm text-fg/85">{scheduled ? t('pause.scheduled') : t('pause.nothingLost')}</p>
          {canDecide ? (
            <WindowPauseActions pause={pause} scheduled={scheduled} busy={busy} pending={pending} onDecide={run} onHandoff={() => setHandoff(true)} />
          ) : (
            <p className="text-xs text-muted">{t('pause.decides', { payer: pause.payerName ?? t('pause.payerFallback') })}</p>
          )}
        </div>
      </div>
      {handoff && <HandoffDialog target={{ kind: 'run', id: pause.runId, title: pause.title }} onSent={(h) => run('handed_off', h.id)} onClose={() => setHandoff(false)} />}
    </section>
  );
}

interface WindowPauseActionsProps {
  pause: LimitPause;
  scheduled: boolean;
  busy: boolean;
  pending: LimitPauseAction | null;
  onDecide: (action: LimitPauseAction) => void;
  onHandoff: () => void;
}

function WindowPauseActions({ pause, scheduled, busy, pending, onDecide, onHandoff }: WindowPauseActionsProps) {
  const left = Math.max(0, 100 - pause.usedPercent);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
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
      {!scheduled && (
        <Button size="sm" variant="outline" icon={<Forward className="size-4" />} disabled={busy} onClick={onHandoff}>
          {t('pause.handoff')}
        </Button>
      )}
      {!scheduled && (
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
  busy,
  pending,
  onDecide,
}: {
  pause: LimitPause;
  inChat: boolean;
  canDecide: boolean;
  busy: boolean;
  pending: LimitPauseAction | null;
  onDecide: (action: LimitPauseAction) => void;
}) {
  return (
    <section aria-label={t('restart.label', { agent: pause.agentName })} className={cn('card-quiet', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <span className="card-quiet-icon" aria-hidden>
          <RotateCcw />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">
              {pause.agentName} · {relativeTime(pause.createdAt)}
            </p>
            <p className="font-medium text-fg">{t('restart.title')}</p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? t('waitingForYou') : t('waiting')}</Badge>
            </div>
          </div>
          <p className="text-sm text-fg/85">{t('restart.description')}</p>
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="primary" icon={<Play className="size-4" />} loading={busy && pending === 'continue'} disabled={busy} onClick={() => onDecide('continue')}>
                {t('continue')}
              </Button>
              <Button size="sm" variant="ghost" icon={<X className="size-4" />} loading={busy && pending === 'cancel'} disabled={busy} onClick={() => onDecide('cancel')}>
                {t('cancel')}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">{t('restart.decides')}</p>
          )}
        </div>
      </div>
    </section>
  );
}
