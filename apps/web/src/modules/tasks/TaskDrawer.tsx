import { useEffect, useState } from 'react';
import { Bot, ExternalLink, Forward, Link2, MoreHorizontal, Plus, Trash2, Workflow, X } from 'lucide-react';
import { HandoffDialog, ModuleSlot, platform, slotEntries } from '@/shell';
import { Button, cn, ConfirmDialog, Disclosure, EmptyState, Menu, type MenuItem, Select, Spinner, toast, type PresenceState, copyWithToast } from '@/ui';
import { useDeleteTask, useTaskDetail, useUpdateTask } from './api';
import { Comments } from './Comments';
import { AssignAgentDialog, RunWorkflowDialog } from './dialogs';
import { ActivitySection, AgentRunsSection, ContextSection, Description, DrawerSection, EditableTitle, Prop, QUIET_FIELD, type RunsWaitingAbove } from './drawer-sections';
import { cardLive, dateFromInput, dateInputValue, formatDate, PRIORITY_LABEL, SOURCE_LABEL } from './format';
import { linearProjectMessages } from './linear-projects.messages';
import { linearProjectOf } from './logic';
import { ActorAvatar } from './parts';
import { DueDateField } from './DueDateField';
import { AssigneeSelect, LabelsInput, PrioritySelect, StatusSelect } from './pickers';
import { RepoSelect, useTaskRepos } from './repos';
import type { TaskAgentRun, TaskDetailResponse } from './types';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

const OPEN_LAYER = '[role="dialog"][aria-modal="true"], [role="menu"]';

export function TaskDrawer({ taskId, onClose, labelSuggestions, state = 'open' }: { taskId: string; onClose: () => void; labelSuggestions: string[]; state?: PresenceState }) {
  const { data, isLoading, error } = useTaskDetail(taskId);
  const open = state === 'open';

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector(OPEN_LAYER)) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  const body = isLoading ? (
    <div className="flex flex-1 items-center justify-center">
      <Spinner />
    </div>
  ) : error || !data ? (
    <div className="flex flex-1 flex-col">
      <div className="flex h-topbar shrink-0 items-center justify-end border-b border-line px-2">
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t('close')}>
          <X className="size-4" />
        </Button>
      </div>
      <EmptyState title={t('taskNotFound')} description={error instanceof Error ? error.message : t('theTaskMayHaveBeen')} />
    </div>
  ) : (
    <DrawerContent key={data.task.id} detail={data} onClose={onClose} labelSuggestions={labelSuggestions} />
  );

  return (
    <div inert={!open} className="fixed inset-0 z-40 flex justify-end lg:absolute lg:inset-y-0 lg:right-0 lg:left-auto lg:z-30">
      <div data-state={state} className="absolute inset-0 motion-fade bg-scrim lg:hidden" onClick={onClose} aria-hidden />
      <aside
        aria-label={t('taskDetails')}
        data-state={state}
        className="relative flex h-full w-full flex-col border-l border-line bg-panel shadow-dialog safe-area-pad motion-drawer-right sm:max-w-[400px] lg:w-[400px] xl:max-w-[440px] xl:w-[440px]"
      >
        {body}
      </aside>
    </div>
  );
}

function DrawerHeader({ detail, actions, onClose, onDelete }: { detail: TaskDetailResponse; actions: MenuItem[]; onClose: () => void; onDelete: () => void }) {
  const { task, key } = detail;
  const linearIdentifier = (task.context['linear'] as { identifier?: string } | undefined)?.identifier;
  const sourceLabel = [SOURCE_LABEL[task.source.kind], linearIdentifier].filter(Boolean).join(' ');
  const copyLink = () => copyWithToast(platform.absoluteUrl(`/tasks/${task.id}`), { copied: t('linkCopied') });
  return (
    <header className="flex h-topbar shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
      <span className="font-mono text-xs text-muted">{key}</span>
      {task.source.kind !== 'hive' && !task.source.url && <span className="truncate text-xs text-subtle">{t('fromSource', { source: sourceLabel })}</span>}
      {task.source.url && (
        <Button variant="ghost" size="sm" className="px-1.5 text-xs" title={t('openSource')} icon={<ExternalLink className="size-3.5" />} onClick={() => void platform.openExternal(task.source.url!)}>
          {sourceLabel}
        </Button>
      )}
      <span className="flex-1" />
      <Menu
        align="end"
        items={[
          ...actions,
          { type: 'separator' },
          { label: t('copyLink'), icon: <Link2 />, onSelect: () => void copyLink() },
          { type: 'separator' },
          { label: t('deleteTask'), icon: <Trash2 />, danger: true, onSelect: onDelete },
        ]}
        trigger={(p) => (
          <Button {...p} ref={p.ref as never} variant="ghost" size="icon-sm" aria-label={t('moreActions')} title={t('moreActions')}>
            <MoreHorizontal className="size-4" />
          </Button>
        )}
      />
      <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t('close')}>
        <X className="size-4" />
      </Button>
    </header>
  );
}

function DrawerContent({ detail, onClose, labelSuggestions }: { detail: TaskDetailResponse; onClose: () => void; labelSuggestions: string[] }) {
  const { task, columns } = detail;
  const update = useUpdateTask(task);
  const del = useDeleteTask();
  const [agentOpen, setAgentOpen] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [adding, setAdding] = useState({ labels: false, due: false });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [waitingAbove, setWaitingAbove] = useState<RunsWaitingAbove>(() => (slotEntries('task.top').length > 0 ? 'unknown' : []));
  const [runShownAbove, setRunShownAbove] = useState<string | null>(null);
  const agentRuns = ((task.context['agentRuns'] as TaskAgentRun[] | undefined) ?? []).slice().reverse();
  const repos = useTaskRepos(task.projectId);
  const showLabels = adding.labels || task.labels.length > 0;
  const showDue = adding.due || !!task.dueAt;
  const board = detail.boards?.find((b) => b.id === task.boardId) ?? null;
  const isDone = columns.find((c) => c.key === task.status)?.isDone ?? false;
  const needsSomeone = !isDone && !runShownAbove && !cardLive(task) && task.assignee?.kind !== 'user';
  const linearProject = linearProjectOf(task)?.name;
  const detailsSummary = [
    `${t('priority')}: ${PRIORITY_LABEL[task.priority].toLowerCase()}`,
    (detail.boards?.length ?? 0) > 1 ? board?.name : null,
    linearProject,
    ...task.labels,
    task.dueAt ? formatDate(task.dueAt) : null,
  ]
    .filter(Boolean)
    .join(', ');
  const actions: MenuItem[] = [
    { label: t('runWorkflow'), icon: <Workflow />, onSelect: () => setWorkflowOpen(true) },
    { label: t('handOff'), icon: <Forward />, onSelect: () => setHandoffOpen(true) },
  ];

  return (
    <>
      <DrawerHeader detail={detail} actions={actions} onClose={onClose} onDelete={() => setConfirmDelete(true)} />

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="flex flex-col gap-3.5 p-4">
          <EditableTitle key={task.id} value={task.title} onSave={(title) => update.mutate({ title })} />
          {task.hidden && <p className="text-sm text-muted">{linearProjectMessages.t('hiddenByLinear')}</p>}
          <dl className="flex flex-col text-sm">
            <Prop label={t('status')}>
              <StatusSelect value={task.status} onChange={(status) => update.mutate({ status })} columns={columns} className={cn('h-control-sm', QUIET_FIELD)} />
            </Prop>
            <Prop label={t('assignee')}>
              <div className="flex items-center gap-2">
                <ActorAvatar actor={task.assignee} />
                <AssigneeSelect value={task.assignee} onChange={(assignee) => update.mutate({ assignee })} className={cn('h-control-sm', QUIET_FIELD)} />
              </div>
            </Prop>
          </dl>
          <ModuleSlot name="task.top" props={{ taskId: task.id, projectId: task.projectId, onWaitingShown: setWaitingAbove, onRunShown: setRunShownAbove }} />
          <Button className="w-full" variant={needsSomeone ? 'primary' : 'secondary'} icon={<Bot className="size-3.5" />} onClick={() => setAgentOpen(true)}>
            {t('assignToAnAgent')}
          </Button>

          <Description key={`d-${task.id}`} value={task.description} onSave={(description) => update.mutate({ description })} />

          <AgentRunsSection runs={agentRuns} />
          <ContextSection detail={detail} waitingAbove={waitingAbove} runShownAbove={runShownAbove} slot={<ModuleSlot name="task.panel" props={{ taskId: task.id, projectId: task.projectId }} />} />
          <DrawerSection title={detail.comments.length ? t('commentsCount', { count: detail.comments.length }) : t('comments')}>
            <Comments taskId={task.id} comments={detail.comments} />
          </DrawerSection>
          <Disclosure title={t('details')} summary={detailsSummary} className="border-t border-line pt-1.5">
            <dl className="flex flex-col text-sm">
              <Prop label={t('priority')}>
                <PrioritySelect value={task.priority} onChange={(priority) => update.mutate({ priority })} className={cn('h-control-sm', QUIET_FIELD)} />
              </Prop>
              {(detail.boards?.length ?? 0) > 1 && (
                <Prop label={t('board2')}>
                  <Select value={task.boardId} onChange={(e) => update.mutate({ boardId: e.target.value })} controlSize="sm" className={QUIET_FIELD} aria-label={t('board2')}>
                    {detail.boards!.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </Select>
                </Prop>
              )}
              {(repos.length > 1 || (task.repoId && repos.length > 0)) && (
                <Prop label={t('repository')}>
                  <RepoSelect
                    repos={repos}
                    value={task.repoId}
                    onChange={(repoId) => update.mutate({ repoId })}
                    emptyLabel={board && board.defaultRepoIds.length === 1 ? t('boardSDefaultRepository') : t('notSelected')}
                    controlSize="sm"
                    className={QUIET_FIELD}
                    aria-label={t('repository')}
                  />
                </Prop>
              )}
              {linearProject && <Prop label={linearProjectMessages.t('linearProject')}>{linearProject}</Prop>}
              {showLabels && (
                <Prop label={t('labels')}>
                  <LabelsInput value={task.labels} onChange={(labels) => update.mutate({ labels })} suggestions={labelSuggestions} quiet autoFocus={adding.labels} />
                </Prop>
              )}
              {showDue && (
                <Prop label={t('dueDate')}>
                  <DueDateField
                    className="-ml-2 h-control-sm w-[calc(100%+0.5rem)]"
                    quiet
                    defaultOpen={adding.due}
                    aria-label={t('dueDate')}
                    value={dateInputValue(task.dueAt)}
                    onChange={(v) => update.mutate({ dueAt: dateFromInput(v) })}
                  />
                </Prop>
              )}
            </dl>
            {(!showLabels || !showDue) && (
              <div className="-ml-2 flex flex-wrap">
                {!showLabels && (
                  <Button variant="ghost" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setAdding((a) => ({ ...a, labels: true }))}>
                    {t('addLabel')}
                  </Button>
                )}
                {!showDue && (
                  <Button variant="ghost" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setAdding((a) => ({ ...a, due: true }))}>
                    {t('addDueDate')}
                  </Button>
                )}
              </div>
            )}
          </Disclosure>
          <ActivitySection detail={detail} />
        </div>
      </div>

      <AssignAgentDialog open={agentOpen} onClose={() => setAgentOpen(false)} task={task} board={board} />
      <RunWorkflowDialog open={workflowOpen} onClose={() => setWorkflowOpen(false)} task={task} />
      {handoffOpen && (
        <HandoffDialog
          target={{ kind: 'task', id: task.id, title: `#${task.number} ${task.title}` }}
          agentId={task.assignee?.kind === 'agent' ? task.assignee.id : null}
          onClose={() => setHandoffOpen(false)}
        />
      )}
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() =>
          del.mutate(task, {
            onSuccess: () => {
              setConfirmDelete(false);
              toast.success(t('taskDeleted'));
              onClose();
            },
          })
        }
        title={t('deleteTheTask')}
        description={task.source.kind === 'linear' ? t('theTaskDisappearsFromThe') : t('thisCannotBeUndone')}
        confirmLabel={t('delete')}
        danger
        loading={del.isPending}
      />
    </>
  );
}
