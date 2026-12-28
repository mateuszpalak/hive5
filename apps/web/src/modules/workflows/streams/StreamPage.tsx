import { useState, type ReactNode } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { Ban, Gauge, MoreHorizontal, Pause, Play, Plus, RefreshCw } from 'lucide-react';
import { WORK_STREAM_GROUPS, type WorkStreamDetail, type WorkStreamGroup, type WorkStreamRestricted } from '@hive/contracts';
import { PageBar, useBreadcrumbTail, useSession } from '@/shell';
import { Badge, Banner, Button, ConfirmDialog, Disclosure, ErrorState, ListGroup, Menu, Spinner, type BadgeTone, type MenuItem } from '@/ui';
import { formatCost } from '../results-logic';
import { ApprovalBox } from './ApprovalBox';
import { useStream, useStreamAction, type StreamActions } from './api';
import { GroupCounts } from './GroupCounts';
import { LimitsDialog } from './LimitsFields';
import { groupLabel, issueText, streamStatus } from './logic';
import { streamsMessages } from './messages';
import { ReplanDialog, TaskDialog } from './PlanDialogs';
import { TaskRow } from './TaskRow';

const { t } = streamsMessages;
type Dialogs = 'limits' | 'replan' | 'add' | 'cancel' | null;

const GROUP_TONE: Record<WorkStreamGroup, BadgeTone> = { needs_you: 'waiting', working: 'working', in_review: 'review', done: 'success', not_started: 'idle' };

const isOver = (stream: Pick<WorkStreamDetail, 'status'>): boolean => stream.status === 'done' || stream.status === 'cancelled';

function menuItems(stream: WorkStreamDetail | WorkStreamRestricted, open: (dialog: Dialogs) => void): MenuItem[] {
  if (isOver(stream)) return [];
  const manage: MenuItem[] =
    !stream.restricted && stream.status === 'running'
      ? [
          { label: t('changeLimits'), icon: <Gauge />, onSelect: () => open('limits') },
          { label: t('addTask'), icon: <Plus />, onSelect: () => open('add') },
          { label: t('changePlan'), icon: <RefreshCw />, onSelect: () => open('replan') },
          { type: 'separator' },
        ]
      : [];
  return stream.canStop ? [...manage, { label: t('cancelStream'), icon: <Ban />, danger: true, onSelect: () => open('cancel') }] : manage;
}

function StreamBar({ stream, mine, action, open }: { stream: WorkStreamDetail | WorkStreamRestricted; mine: boolean; action: StreamActions; open: (dialog: Dialogs) => void }) {
  useBreadcrumbTail({ label: t('tab'), to: '/workflows', search: { tab: 'streams' } }, stream.title);
  const status = streamStatus(stream, mine);
  const items = menuItems(stream, open);
  const running = stream.status === 'running';
  return (
    <PageBar
      title={stream.title}
      back={{ to: '/workflows', search: { tab: 'streams' }, label: t('back') }}
      status={<Badge tone={status.tone}>{status.label}</Badge>}
      actions={
        <>
          {running && stream.paused && mine && (
            <Button variant="primary" icon={<Play className="size-4" />} loading={action.isPending} onClick={() => action.mutate({ path: 'resume' })}>
              {t('resume')}
            </Button>
          )}
          {running && !stream.paused && stream.canStop && (
            <Button icon={<Pause className="size-4" />} loading={action.isPending} onClick={() => action.mutate({ path: 'pause' })}>
              {t('pause')}
            </Button>
          )}
          {items.length > 0 && (
            <Menu
              items={items}
              trigger={(p) => (
                <Button {...p} variant="ghost" size="icon" aria-label={t('more')}>
                  <MoreHorizontal className="size-4" />
                </Button>
              )}
            />
          )}
        </>
      }
    />
  );
}

function Notices({ stream, open }: { stream: WorkStreamDetail; open: (dialog: Dialogs) => void }) {
  if (stream.status !== 'running') return null;
  if (stream.paused) return <Banner title={t('pausedTitle')}>{t('pausedHint')}</Banner>;
  if (!stream.budgetUsedUp) return null;
  return (
    <Banner tone="warning" title={t('budgetTitle')} action={<Button onClick={() => open('limits')}>{t('changeLimits')}</Button>}>
      {t('budgetHint')}
    </Banner>
  );
}

function Spend({ stream }: { stream: WorkStreamDetail }) {
  const { limits, spend } = stream;
  if (!limits) return null;
  const facts = [
    t('paysYou'),
    `${t('spent')} ${t('spentOf', { spent: formatCost(spend.costUsd, spend.partial), budget: formatCost(limits.budgetUsd, false) })}`,
    t('startsUsed', { used: spend.starts, max: limits.maxStarts }),
    t('parallelMax', { count: limits.maxParallel }),
  ];
  return (
    <div className="text-small text-muted" data-testid="stream-spend">
      <p>{facts.join(' · ')}</p>
      {spend.partial && <p>{t('partialCost')}</p>}
    </div>
  );
}

function PlanState({ stream, action, open }: { stream: WorkStreamDetail; action: StreamActions; open: (dialog: Dialogs) => void }) {
  const runLink = stream.planner.runId && (
    <Link to="/workflows/runs/$runId" params={{ runId: stream.planner.runId }} className="text-small text-muted underline hover:text-ink">
      {t('openRun')}
    </Link>
  );
  const keep = stream.approvedVersion !== null && <Button onClick={() => action.mutate({ path: 'keep-plan' })}>{t('keepApproved')}</Button>;
  if (stream.status === 'planning') {
    return (
      <section className="space-y-3 rounded-xl border border-line-strong bg-panel p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <Spinner />
          <div>
            <h2 className="text-sm font-medium">{t('planningTitle', { agent: stream.planner.name })}</h2>
            <p className="text-small text-muted">{stream.planner.waits ? t('planningWaits') : t('planningHint')}</p>
            {runLink}
          </div>
        </div>
        {keep}
      </section>
    );
  }
  if (stream.status === 'plan_failed') {
    return (
      <section className="space-y-3 rounded-xl border border-line-strong bg-panel p-4 sm:p-5">
        <h2 className="text-sm font-medium">{t('planFailedTitle')}</h2>
        <ul className="list-disc space-y-1 pl-4 text-small text-muted">
          {stream.issues.map((issue, i) => (
            <li key={i} className="break-words">
              {issueText(issue)}
            </li>
          ))}
        </ul>
        {runLink}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => open('replan')}>
            {t('changePlan')}
          </Button>
          {keep}
        </div>
      </section>
    );
  }
  if (stream.status !== 'proposed' || !stream.plan) return null;
  return <ApprovalBox key={stream.plan.hash} stream={stream} plan={stream.plan} action={action} onReplan={() => open('replan')} />;
}

function Groups({ stream, action, add }: { stream: WorkStreamDetail; action: StreamActions; add: ReactNode }) {
  const planOnly = stream.approvedVersion === null;
  const groups = WORK_STREAM_GROUPS.map((group) => ({ group, tasks: stream.tasks.filter((x) => x.group === group) })).filter((g) => g.tasks.length);
  return groups.map(({ group, tasks }) => (
    <ListGroup
      key={group}
      label={
        planOnly ? (
          t('planTasks')
        ) : (
          <span className="inline-flex items-center gap-2">
            <Badge tone={GROUP_TONE[group]}>{groupLabel(group, true)}</Badge>
            <span className="font-mono tabular-nums">{tasks.length}</span>
          </span>
        )
      }
      actions={group === 'not_started' ? add : undefined}
      data-testid={`stream-group-${group}`}
    >
      {tasks.map((task) => (
        <TaskRow key={task.key} stream={stream} task={task} action={action} />
      ))}
    </ListGroup>
  ));
}

function StreamBody({ stream, action, open }: { stream: WorkStreamDetail; action: StreamActions; open: (dialog: Dialogs) => void }) {
  const add = stream.status === 'proposed' && (
    <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => open('add')}>
      {t('addTask')}
    </Button>
  );
  return (
    <>
      <Notices stream={stream} open={open} />
      <div className="mx-auto w-full max-w-4xl flex-1 space-y-6 px-4 py-5 sm:px-6">
        <Spend stream={stream} />
        <PlanState stream={stream} action={action} open={open} />
        <Groups stream={stream} action={action} add={add} />
        <Disclosure title={t('goal')}>
          <p className="max-w-prose text-sm break-words whitespace-pre-wrap">{stream.goal}</p>
        </Disclosure>
      </div>
    </>
  );
}

export function StreamPage() {
  const { streamId } = useParams({ strict: false }) as { streamId: string };
  const query = useStream(streamId);
  const action = useStreamAction(streamId);
  const { user } = useSession();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const close = () => setDialog(null);
  const stream = query.data;
  if (query.isPending) {
    return (
      <div className="grid place-items-center py-16">
        <Spinner />
      </div>
    );
  }
  if (!stream) return <ErrorState title={t('loadFailed')} error={query.error} onRetry={() => void query.refetch()} />;
  const mine = stream.payer.id === user.id;
  return (
    <div className="flex min-h-full flex-col">
      <StreamBar stream={stream} mine={mine} action={action} open={setDialog} />
      {stream.restricted ? (
        <div className="mx-auto w-full max-w-4xl flex-1 space-y-3 px-4 py-5 sm:px-6">
          <p className="text-sm">{t('paysName', { name: stream.payer.name })}</p>
          <GroupCounts counts={stream.counts} mine={false} />
          <p className="text-small text-muted">{t('restricted')}</p>
        </div>
      ) : (
        <StreamBody stream={stream} action={action} open={setDialog} />
      )}
      {!stream.restricted && dialog === 'limits' && <LimitsDialog stream={stream} action={action} onClose={close} />}
      {!stream.restricted && dialog === 'add' && <TaskDialog stream={stream} task={null} action={action} onClose={close} />}
      {dialog === 'replan' && <ReplanDialog action={action} onClose={close} />}
      <ConfirmDialog
        open={dialog === 'cancel'}
        onClose={close}
        title={t('cancelConfirm')}
        description={t('cancelHint')}
        confirmLabel={t('cancelStream')}
        danger
        loading={action.isPending}
        onConfirm={() => action.mutate({ path: 'cancel' }, { onSettled: close })}
      />
    </div>
  );
}
