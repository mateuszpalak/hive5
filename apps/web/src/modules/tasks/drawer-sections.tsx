import { useEffect, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { CONTINUABLE_RUN_STATUSES } from '@hive/contracts';
import { ExternalLink, MessageSquare, MessageSquarePlus, Workflow } from 'lucide-react';
import { platform, useServerCapability } from '@/shell';
import { Badge, Button, Markdown, Textarea } from '@/ui';
import { activityText, linkView, relativeTime, RUN_STATUS_LABEL, RUN_STATUS_TONE } from './format';
import { ActorAvatar, actorDisplayName, useActorLookup } from './parts';
import type { TaskAgentRun, TaskDetailResponse } from './types';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

const FINISHED_RUN: readonly TaskAgentRun['status'][] = CONTINUABLE_RUN_STATUSES;
const ACTIVITY_PREVIEW = 8;

export function DrawerSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-3">
      <div className="mb-2 flex min-h-5 items-center gap-2">
        <h3 className="flex-1 text-xs font-medium text-subtle">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-8 grid-cols-[86px_minmax(0,1fr)] items-center gap-2.5">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

export const QUIET_FIELD = '-ml-2 w-[calc(100%+0.5rem)] border-transparent bg-transparent hover:border-line-strong focus:border-honey [&:not(:hover):not(:focus)]:bg-none';

export function EditableTitle({ value, onSave }: { value: string; onSave: (v: string) => void }) {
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
      className="-mx-1 field-sizing-content w-[calc(100%+0.5rem)] resize-none rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-lg font-semibold text-ink hover:bg-selected focus:border-honey focus:bg-transparent focus:shadow-ring-honey focus:outline-none"
    />
  );
}

export function Description({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  if (editing) {
    return (
      <div className="space-y-2">
        <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={8} autoFocus placeholder={t('descriptionInMarkdown')} aria-label={t('description')} />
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
    );
  }
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className="-mx-1 block w-[calc(100%+0.5rem)] rounded-sm px-1 py-0.5 text-left text-sm text-muted transition-colors duration-(--motion-normal) hover:bg-selected motion-reduce:transition-none"
      aria-label={t('editDescription')}
    >
      {value.trim() ? <Markdown className="text-muted">{value}</Markdown> : <span className="text-subtle">{t('addADescription')}</span>}
    </button>
  );
}

export function AgentRunsSection({ runs }: { runs: TaskAgentRun[] }) {
  const canContinue = useServerCapability('run-continue') === true;
  if (runs.length === 0) return null;
  return (
    <DrawerSection title={t('agentRuns')}>
      <ul className="space-y-1.5">
        {runs.map((r) => (
          <li key={r.runId} className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-line px-2.5 py-1.5">
            <ActorAvatar actor={{ kind: 'agent', id: r.agentId }} />
            <Link to="/agents/runs/$runId" params={{ runId: r.runId }} className="min-w-0 flex-1 truncate text-ink hover:underline">
              {r.agentName}
            </Link>
            <span className="font-mono text-xs text-muted">{relativeTime(r.startedAt)}</span>
            <Badge tone={RUN_STATUS_TONE[r.status]}>{RUN_STATUS_LABEL[r.status]}</Badge>
            {canContinue && FINISHED_RUN.includes(r.status) && (
              <Link
                to="/agents/runs/$runId"
                params={{ runId: r.runId }}
                hash="continue"
                className="inline-flex min-h-10 items-center gap-1 text-xs font-medium text-link hover:underline sm:min-h-0"
                data-testid="task-run-continue"
              >
                <MessageSquarePlus className="size-3.5" aria-hidden />
                {t('agentRuns.continue')}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </DrawerSection>
  );
}

export function ContextSection({ detail, slot }: { detail: TaskDetailResponse; slot: ReactNode }) {
  const { task } = detail;
  const conversation = task.context.conversation;
  if (!conversation && task.links.length === 0) return <>{slot}</>;
  return (
    <>
      <DrawerSection title={t('context')}>
        <div className="space-y-2">
          {conversation && (
            <details className="group rounded-md border border-line">
              <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 px-2.5 text-sm [&::-webkit-details-marker]:hidden">
                <MessageSquare className="size-3.5 shrink-0 text-muted" aria-hidden />
                <span className="flex-1 text-ink">{t('contextConversation')}</span>
                <Link
                  to={`/chat/${conversation.channelId}`}
                  search={{ message: conversation.messageId } as never}
                  className="text-xs font-medium text-link hover:underline"
                  onClick={(e) => e.stopPropagation()}
                >
                  {t('openInChat')}
                </Link>
              </summary>
              <div className="max-h-72 overflow-y-auto border-t border-line px-2.5 py-2 text-sm scrollbar-thin">
                <Markdown>{conversation.transcript || t('emptyConversation')}</Markdown>
              </div>
            </details>
          )}
          {task.links.map((l, i) => {
            const v = linkView(l);
            const icon = !v.to ? <ExternalLink aria-hidden /> : l.kind === 'workflow_run' ? <Workflow aria-hidden /> : <MessageSquare aria-hidden />;
            const row = 'flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm text-ink hover:bg-selected [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted';
            return v.to ? (
              <Link key={i} to={v.to} className={row}>
                {icon}
                <span className="truncate">{v.label}</span>
              </Link>
            ) : (
              <button key={i} type="button" className={row} onClick={() => void platform.openExternal(v.href!)}>
                {icon}
                <span className="truncate">{v.label}</span>
              </button>
            );
          })}
        </div>
      </DrawerSection>
      {slot}
    </>
  );
}

export function ActivitySection({ detail }: { detail: TaskDetailResponse }) {
  const lookup = useActorLookup();
  const [all, setAll] = useState(false);
  const items = detail.activity.slice().reverse();
  const shown = all ? items : items.slice(0, ACTIVITY_PREVIEW);
  return (
    <DrawerSection
      title={t('activity')}
      action={
        items.length > ACTIVITY_PREVIEW && (
          <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)}>
            {all ? t('activity.showLess') : t('activity.showAll', { count: items.length })}
          </Button>
        )
      }
    >
      {items.length === 0 ? (
        <p className="text-sm text-subtle">{t('noActivity')}</p>
      ) : (
        <ol className="space-y-1">
          {shown.map((a) => (
            <li key={a.id} className="flex gap-2 text-sm text-muted">
              <span className="min-w-14 shrink-0 pt-px font-mono text-xs whitespace-nowrap text-subtle" title={a.createdAt}>
                {relativeTime(a.createdAt)}
              </span>
              <span className="min-w-0">
                <span className="text-ink">{actorDisplayName(a.actor, lookup)}</span> {activityText(a, lookup.name)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </DrawerSection>
  );
}

export function CreatedBy({ detail }: { detail: TaskDetailResponse }) {
  const lookup = useActorLookup();
  const { task } = detail;
  return (
    <span className="flex min-w-0 items-center gap-2 text-muted">
      <ActorAvatar actor={task.createdBy} />
      <span className="truncate">
        {actorDisplayName(task.createdBy, lookup)} · {relativeTime(task.createdAt)}
      </span>
    </span>
  );
}
