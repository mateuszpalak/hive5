import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronRight, GitPullRequest } from 'lucide-react';
import type { WorkStreamDetail, WorkStreamTaskView } from '@hive/contracts';
import { Button, cn, ConfirmDialog, ExternalAnchor } from '@/ui';
import { planTasksOf, type StreamActions } from './api';
import { holdText, isChangeable, withoutTask } from './logic';
import { streamsMessages } from './messages';
import { TaskDialog } from './PlanDialogs';

const { t } = streamsMessages;
const LINK = 'inline-flex min-h-6 items-center gap-1 rounded-sm text-muted hover:text-ink hover:underline pointer-coarse:min-h-11';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-subtle">{label}</dt>
      <dd className="text-sm break-words whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

function PullRequest({ pr }: { pr: NonNullable<WorkStreamTaskView['pullRequest']> }) {
  return (
    <ExternalAnchor href={pr.url} className={LINK}>
      <GitPullRequest className="size-3.5" aria-hidden />
      {pr.repo.split('/').at(-1)} #{pr.number}
      {(pr.state === 'merged' || pr.state === 'closed') && <span className="text-subtle">({t(`pr.${pr.state}`)})</span>}
    </ExternalAnchor>
  );
}

type Asking = 'edit' | 'remove' | 'retry' | 'done' | null;

function TaskActions({ stream, task, action }: { stream: WorkStreamDetail; task: WorkStreamTaskView; action: StreamActions }) {
  const [asking, setAsking] = useState<Asking>(null);
  const close = () => setAsking(null);
  const planOpen = stream.status === 'proposed' || stream.status === 'running';
  const canEdit = planOpen && isChangeable(task) && !!stream.plan;
  const canRetry = stream.status === 'running' && task.state === 'failed';
  const canFinish = planOpen && (task.state === 'failed' || task.state === 'in_review');
  return (
    <div className="flex flex-wrap gap-2 empty:hidden">
      {canRetry && <Button onClick={() => setAsking('retry')}>{t('retry')}</Button>}
      {canFinish && <Button onClick={() => setAsking('done')}>{t('markDone')}</Button>}
      {canEdit && <Button onClick={() => setAsking('edit')}>{t('editTask')}</Button>}
      {canEdit && stream.tasks.length > 1 && (
        <Button variant="ghost" onClick={() => setAsking('remove')}>
          {t('removeTask')}
        </Button>
      )}
      {asking === 'edit' && <TaskDialog stream={stream} task={task} action={action} onClose={close} />}
      <ConfirmDialog
        open={asking === 'remove'}
        onClose={close}
        title={t('removeConfirm', { title: task.title })}
        description={`${t('removeHint')} ${t('editHint')}`}
        confirmLabel={t('removeTask')}
        loading={action.isPending}
        onConfirm={() => action.mutate({ path: 'plan', body: { baseHash: stream.plan?.hash ?? '', tasks: withoutTask(planTasksOf(stream), task.key) } }, { onSettled: close })}
      />
      <ConfirmDialog
        open={asking === 'retry'}
        onClose={close}
        title={t('retry')}
        description={t('retryHint')}
        confirmLabel={t('retry')}
        loading={action.isPending}
        onConfirm={() => action.mutate({ path: `tasks/${task.key}/retry` }, { onSettled: close })}
      />
      <ConfirmDialog
        open={asking === 'done'}
        onClose={close}
        title={t('markDoneConfirm', { title: task.title })}
        description={t('markDoneHint')}
        confirmLabel={t('markDone')}
        loading={action.isPending}
        onConfirm={() => action.mutate({ path: `tasks/${task.key}/done` }, { onSettled: close })}
      />
    </div>
  );
}

export function TaskRow({ stream, task, action }: { stream: WorkStreamDetail; task: WorkStreamTaskView; action: StreamActions }) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? (stream.status === 'proposed' && isChangeable(task));
  const titleOf = (key: string) => stream.tasks.find((x) => x.key === key)?.title ?? key;
  const hold = holdText(task, titleOf);
  const note = task.reason ? t(`reason.${task.reason}`) : hold;
  const bodyId = `stream-task-${task.key}`;
  return (
    <li className="px-3 py-2.5 sm:px-4" data-testid={`stream-task-${task.key}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setToggled(!open)}
          className="flex min-h-6 min-w-0 flex-1 basis-60 items-start gap-1.5 rounded-sm text-left text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          <ChevronRight aria-hidden className={cn('mt-0.5 size-4 shrink-0 text-subtle transition-transform motion-reduce:transition-none pointer-coarse:mt-0', open && 'rotate-90')} />
          <span className="min-w-0 break-words">{task.title}</span>
        </button>
        <span className="flex flex-wrap items-center gap-x-4 pl-5.5 text-small text-muted sm:pl-0">
          <span>{task.agentName}</span>
          {task.repoName && <span>{task.repoName}</span>}
          {task.attempt > 1 && <span>{t('attempt', { count: task.attempt })}</span>}
          {task.pullRequest && <PullRequest pr={task.pullRequest} />}
          {task.runId && (
            <Link to="/workflows/runs/$runId" params={{ runId: task.runId }} className={LINK}>
              {t('openRun')}
            </Link>
          )}
        </span>
      </div>
      {(note || task.doneByHand) && <p className="mt-0.5 pl-5.5 text-small text-muted">{task.doneByHand ? t('doneByHand') : note}</p>}
      {task.reason && task.detail && <p className="mt-0.5 line-clamp-3 pl-5.5 text-small break-words text-muted">{task.detail}</p>}
      <div id={bodyId} hidden={!open} className="mt-3 max-w-prose space-y-3 pl-5.5">
        {open && (
          <>
            <dl className="space-y-3">
              <Fact label={t('descriptionField')}>{task.description}</Fact>
              <div>
                <dt className="text-xs text-subtle">{t('criteria')}</dt>
                <dd>
                  <ul className="list-disc space-y-0.5 pl-4 text-sm">
                    {task.acceptanceCriteria.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </dd>
              </div>
              {task.dependsOn.length > 0 && <Fact label={t('dependsField')}>{task.dependsOn.map(titleOf).join(', ')}</Fact>}
              {task.branch && (
                <Fact label={t('branch')}>
                  <span className="font-mono text-small break-all">{task.branch}</span>
                </Fact>
              )}
            </dl>
            <TaskActions stream={stream} task={task} action={action} />
          </>
        )}
      </div>
    </li>
  );
}
