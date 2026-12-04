import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { CONTINUABLE_RUN_STATUSES } from '@hive/contracts';
import { Bot, ExternalLink, History, Link2, MessageSquare, MessageSquarePlus, MessageSquareText, MoreHorizontal, Pencil, Trash2, Workflow, X } from 'lucide-react';
import { HandoffButton, ModuleSlot, platform, useServerCapability, useSession } from '@/shell';
import { Avatar, Badge, Button, ConfirmDialog, EmptyState, Markdown, Menu, Select, shortcutTooltip, Spinner, Tabs, Textarea, toast, type PresenceState } from '@/ui';
import { useCommentMutations, useDeleteTask, useTaskDetail, useUpdateTask } from './api';
import { CommentBody } from './CommentBody';
import { AssignAgentDialog, RunWorkflowDialog } from './dialogs';
import { activityText, dateFromInput, dateInputValue, linkView, relativeTime, RUN_STATUS_LABEL } from './format';
import { ActorAvatar, SourceBadge, actorDisplayName, useActorLookup } from './parts';
import { DueDateField } from './DueDateField';
import { AssigneeSelect, LabelsInput, PrioritySelect, StatusSelect } from './pickers';
import { RepoSelect, useTaskRepos } from './repos';
import type { TaskAgentRun, TaskComment, TaskDetailResponse } from './types';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

/** PLQ-613 (D67): run statuses that can take "Add instruction" (`CONTINUABLE_RUN_STATUSES`) */
const FINISHED_RUN: readonly TaskAgentRun['status'][] = CONTINUABLE_RUN_STATUSES;

/**
 * The task's details and editing: the board's own panel beside its columns (full screen on phones,
 * sliding in from the right edge; `state` 'closed' while it slides out). D61: no right sidebar.
 */
export function TaskDrawer({ taskId, onClose, labelSuggestions, state = 'open' }: { taskId: string; onClose: () => void; labelSuggestions: string[]; state?: PresenceState }) {
  const { data, isLoading, error } = useTaskDetail(taskId);
  const open = state === 'open';

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"][aria-modal="true"]')) onClose();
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
      <div className="flex justify-end p-2">
        <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('close')}>
          <X className="size-4" />
        </Button>
      </div>
      <EmptyState title={t('taskNotFound')} description={error instanceof Error ? error.message : t('theTaskMayHaveBeen')} />
    </div>
  ) : (
    <DrawerContent detail={data} onClose={onClose} labelSuggestions={labelSuggestions} />
  );

  return (
    <div inert={!open} className="fixed inset-0 z-40 flex justify-end md:static md:inset-auto md:z-auto md:h-full">
      <div data-state={state} className="absolute inset-0 motion-fade bg-black/40 md:hidden" onClick={onClose} aria-hidden />
      <aside
        aria-label={t('taskDetails')}
        data-state={state}
        className="relative flex h-full w-full flex-col max-md:motion-drawer-right border-l border-border bg-surface shadow-pop safe-area-pad sm:max-w-xl md:w-[34rem] md:max-w-none md:shadow-none"
      >
        {body}
      </aside>
    </div>
  );
}

function DrawerContent({ detail, onClose, labelSuggestions }: { detail: TaskDetailResponse; onClose: () => void; labelSuggestions: string[] }) {
  const { task, columns, key } = detail;
  const update = useUpdateTask(task);
  const del = useDeleteTask();
  const lookup = useActorLookup();
  const [tab, setTab] = useState<'comments' | 'activity'>('comments');
  const [agentOpen, setAgentOpen] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const canContinue = useServerCapability('run-continue') === true;
  const agentRuns = ((task.context['agentRuns'] as TaskAgentRun[] | undefined) ?? []).slice().reverse();
  const conversation = task.context.conversation;
  const linearIdentifier = (task.context['linear'] as { identifier?: string } | undefined)?.identifier;
  // PLQ-453 (D36): shown when the project has several repositories (or the task already names one)
  const repos = useTaskRepos(task.projectId);
  const board = detail.boards?.find((b) => b.id === task.boardId) ?? null;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(platform.absoluteUrl(`/tasks/${task.id}`));
      toast.success(t('linkCopied'));
    } catch {
      toast.error(t('couldNotCopyTheLink'));
    }
  };

  return (
    <>
      <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <span className="font-mono text-xs text-muted">{key}</span>
        <SourceBadge kind={task.source.kind} />
        {task.source.url && (
          <Button variant="ghost" size="sm" className="px-2 text-xs" icon={<ExternalLink className="size-3.5" />} onClick={() => void platform.openExternal(task.source.url!)}>
            {linearIdentifier ?? t('openSource')}
          </Button>
        )}
        <span className="flex-1" />
        <Menu
          align="end"
          items={[
            { label: t('copyLink'), icon: <Link2 />, onSelect: () => void copyLink() },
            { type: 'separator' },
            { label: t('deleteTask'), icon: <Trash2 />, danger: true, onSelect: () => setConfirmDelete(true) },
          ]}
          trigger={(p) => (
            <Button {...p} ref={p.ref as never} variant="ghost" size="icon-sm" aria-label={t('more')}>
              <MoreHorizontal className="size-4" />
            </Button>
          )}
        />
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t('close')}>
          <X className="size-4" />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="space-y-5 px-4 py-4 sm:px-5">
          <EditableTitle key={task.id} value={task.title} onSave={(title) => update.mutate({ title })} />

          <dl className="grid grid-cols-[7rem_1fr] items-center gap-x-3 gap-y-2.5 text-sm">
            {(detail.boards?.length ?? 0) > 1 && (
              <Prop label={t('board2')}>
                {/* D36: another board of the project; the task keeps its number, its column maps by key or to the first one */}
                <Select value={task.boardId} onChange={(e) => update.mutate({ boardId: e.target.value })} controlSize="sm" aria-label={t('board2')}>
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
                  aria-label={t('repository')}
                />
              </Prop>
            )}
            <Prop label="Status">
              <StatusSelect value={task.status} onChange={(status) => update.mutate({ status })} columns={columns} className="h-control-sm" />
            </Prop>
            <Prop label={t('priority')}>
              <PrioritySelect value={task.priority} onChange={(priority) => update.mutate({ priority })} className="h-control-sm" />
            </Prop>
            <Prop label={t('assignee')}>
              <div className="flex items-center gap-2">
                <ActorAvatar actor={task.assignee} size="sm" />
                <AssigneeSelect value={task.assignee} onChange={(assignee) => update.mutate({ assignee })} className="h-control-sm" />
              </div>
            </Prop>
            <Prop label={t('labels')}>
              <LabelsInput value={task.labels} onChange={(labels) => update.mutate({ labels })} suggestions={labelSuggestions} />
            </Prop>
            <Prop label={t('dueDate')}>
              <DueDateField className="h-control-sm" aria-label={t('dueDate')} value={dateInputValue(task.dueAt)} onChange={(v) => update.mutate({ dueAt: dateFromInput(v) })} />
            </Prop>
            <Prop label={t('created')}>
              <span className="flex items-center gap-2 text-muted">
                <ActorAvatar actor={task.createdBy} />
                {actorDisplayName(task.createdBy, lookup)} · {relativeTime(task.createdAt)}
              </span>
            </Prop>
          </dl>

          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="sm" icon={<Bot className="size-4" />} onClick={() => setAgentOpen(true)}>
              {t('assignToAnAgent')}
            </Button>
            {/* PLAN §5a: run it on the account of a teammate with free Claude limits */}
            <HandoffButton variant="outline" target={{ kind: 'task', id: task.id, title: `#${task.number} ${task.title}` }} agentId={task.assignee?.kind === 'agent' ? task.assignee.id : null} />
            <Button variant="outline" size="sm" icon={<Workflow className="size-4" />} onClick={() => setWorkflowOpen(true)}>
              {t('runWorkflow')}
            </Button>
          </div>

          <Description key={`d-${task.id}`} value={task.description} onSave={(description) => update.mutate({ description })} />

          {conversation && (
            <Section icon={<MessageSquareText />} title={t('contextConversation')}>
              <div className="max-h-72 overflow-y-auto rounded-xl border border-border bg-surface-2/60 px-3 py-2 text-sm scrollbar-thin">
                <Markdown>{conversation.transcript || t('emptyConversation')}</Markdown>
              </div>
              <Link
                to={`/chat/${conversation.channelId}`}
                search={{ message: conversation.messageId } as never}
                className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-accent-hover hover:underline dark:text-accent"
              >
                <MessageSquare className="size-3.5" /> {t('openInChat')}
              </Link>
            </Section>
          )}

          <ModuleSlot name="task.panel" props={{ taskId: task.id, projectId: task.projectId }} />

          {agentRuns.length > 0 && (
            <Section icon={<Bot />} title={t('agentRuns')}>
              <ul className="space-y-1.5">
                {agentRuns.map((r) => (
                  <li key={r.runId} className="flex items-center gap-2 text-sm">
                    <ActorAvatar actor={{ kind: 'agent', id: r.agentId }} />
                    <span className="min-w-0 flex-1 truncate">{r.agentName}</span>
                    <Badge tone={r.status === 'succeeded' ? 'success' : r.status === 'failed' ? 'danger' : r.status === 'running' ? 'info' : 'neutral'}>{RUN_STATUS_LABEL[r.status]}</Badge>
                    <span className="text-xs text-subtle">{relativeTime(r.startedAt)}</span>
                    {canContinue && FINISHED_RUN.includes(r.status) && (
                      <Link
                        to="/agents/runs/$runId"
                        params={{ runId: r.runId }}
                        hash="continue"
                        className="inline-flex min-h-10 items-center gap-1 text-xs font-medium text-link hover:text-link-hover hover:underline sm:min-h-0"
                        data-testid="task-run-continue"
                      >
                        <MessageSquarePlus className="size-3.5" aria-hidden />
                        {t('agentRuns.continue')}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {task.links.length > 0 && (
            <Section icon={<Link2 />} title={t('related')}>
              <ul className="space-y-1">
                {task.links.map((l, i) => {
                  const v = linkView(l);
                  return (
                    <li key={i} className="text-sm">
                      {v.to ? (
                        <Link to={v.to} className="inline-flex items-center gap-1.5 text-accent-hover hover:underline dark:text-accent">
                          {l.kind === 'workflow_run' ? <Workflow className="size-3.5" /> : <MessageSquare className="size-3.5" />}
                          {v.label}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void platform.openExternal(v.href!)}
                          className="inline-flex max-w-full items-center gap-1.5 text-left text-accent-hover hover:underline dark:text-accent"
                        >
                          <ExternalLink className="size-3.5 shrink-0" />
                          <span className="truncate">{v.label}</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}

          <div>
            <Tabs
              items={[
                { id: 'comments', label: t('comments'), icon: <MessageSquare />, badge: detail.comments.length ? <span className="text-xs text-subtle">{detail.comments.length}</span> : undefined },
                { id: 'activity', label: t('activity'), icon: <History /> },
              ]}
              value={tab}
              onChange={setTab}
            />
            <div className="pt-3">{tab === 'comments' ? <Comments taskId={task.id} comments={detail.comments} /> : <ActivityList detail={detail} />}</div>
          </div>
        </div>
      </div>

      <AssignAgentDialog open={agentOpen} onClose={() => setAgentOpen(false)} task={task} board={board} />
      <RunWorkflowDialog open={workflowOpen} onClose={() => setWorkflowOpen(false)} task={task} />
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

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase [&>svg]:size-3.5">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  );
}

function EditableTitle({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const v = draft.trim();
    if (!v) return setDraft(value);
    if (v !== value) onSave(v);
  };
  return (
    <textarea
      value={draft}
      onChange={(e) => setDraft(e.target.value.replace(/\n/g, ' '))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
        if (e.key === 'Escape') {
          e.stopPropagation();
          setDraft(value);
        }
      }}
      rows={1}
      maxLength={500}
      aria-label={t('taskTitle')}
      className="field-sizing-content w-full resize-none rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-lg leading-snug font-semibold text-fg hover:border-border focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none"
    />
  );
}

function Description({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  return (
    <Section icon={<Pencil />} title={t('description')}>
      {editing ? (
        <div className="space-y-2">
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={8} autoFocus placeholder={t('descriptionInMarkdown')} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                if (draft !== value) onSave(draft);
                setEditing(false);
              }}
            >
              {t('save')}
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="block w-full rounded-xl border border-transparent px-1 py-1 text-left text-sm hover:border-border"
          aria-label={t('editDescription')}
        >
          {value.trim() ? <Markdown>{value}</Markdown> : <span className="text-subtle">{t('addADescription')}</span>}
        </button>
      )}
    </Section>
  );
}

function Comments({ taskId, comments }: { taskId: string; comments: TaskComment[] }) {
  const { user } = useSession();
  const { add, edit, remove } = useCommentMutations(taskId);
  const lookup = useActorLookup();
  const [body, setBody] = useState('');
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const submit = () => {
    const text = body.trim();
    if (!text) return;
    add.mutate(text, { onSuccess: () => setBody('') });
  };

  return (
    <div className="space-y-3">
      {comments.length === 0 && <p className="text-sm text-subtle">{t('noComments')}</p>}
      <ul className="space-y-3">
        {comments.map((c) => {
          const mine = c.author.kind === 'user' && c.author.id === user.id;
          const external = typeof c.metadata['author'] === 'string' ? (c.metadata['author'] as string) : null;
          const name = external ?? actorDisplayName(c.author, lookup);
          return (
            <li key={c.id} className="flex gap-2.5">
              {external ? <Avatar name={external} size="sm" /> : <ActorAvatar actor={c.author} size="sm" />}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                  <span className="font-semibold text-fg">{name}</span>
                  {c.metadata['source'] === 'linear' && <Badge>Linear</Badge>}
                  <span className="text-subtle">{relativeTime(c.createdAt)}</span>
                  {c.editedAt && <span className="text-subtle">(edytowany)</span>}
                  {mine && editing?.id !== c.id && (
                    <span className="ml-auto flex gap-1">
                      <button type="button" className="text-subtle hover:text-fg" onClick={() => setEditing({ id: c.id, body: c.body })}>
                        {t('edit')}
                      </button>
                      <button type="button" className="text-subtle hover:text-danger" onClick={() => remove.mutate(c.id)}>
                        {t('delete')}
                      </button>
                    </span>
                  )}
                </div>
                {editing?.id === c.id ? (
                  <div className="mt-1 space-y-2">
                    <Textarea value={editing.body} onChange={(e) => setEditing({ id: c.id, body: e.target.value })} rows={3} autoFocus />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        {t('cancel')}
                      </Button>
                      <Button size="sm" variant="primary" loading={edit.isPending} onClick={() => edit.mutate({ id: c.id, body: editing.body }, { onSuccess: () => setEditing(null) })}>
                        {t('save')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <CommentBody comment={c} />
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <div ref={endRef} className="space-y-2">
        <Textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          rows={3}
          placeholder={t('writeAComment')}
          aria-label={t('newComment')}
        />
        <div className="flex justify-end">
          <Button variant="primary" size="sm" onClick={submit} loading={add.isPending} disabled={!body.trim()} title={shortcutTooltip(t('comment'), 'mod+enter')}>
            {t('comment')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ActivityList({ detail }: { detail: TaskDetailResponse }) {
  const lookup = useActorLookup();
  const items = detail.activity.slice().reverse();
  if (items.length === 0) return <p className="text-sm text-subtle">{t('noActivity')}</p>;
  return (
    <ol className="relative space-y-3 border-l border-border pl-4">
      {items.map((a) => (
        <li key={a.id} className="relative text-sm">
          <span className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-surface-3 ring-2 ring-surface" aria-hidden />
          <span className="font-medium">{actorDisplayName(a.actor, lookup)}</span> <span className="text-muted">{activityText(a, lookup.name)}</span>
          <span className="ml-1.5 text-xs text-subtle">{relativeTime(a.createdAt)}</span>
        </li>
      ))}
    </ol>
  );
}
