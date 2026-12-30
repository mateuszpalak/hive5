import { RUN_STATUSES, type RunStatus, type Task, type TaskLink, type TaskLinkInfo, type TaskPriority, type TaskSourceKind, type WorkflowRunStatus } from '@hive/contracts';
import { formatDateParts, formatRelative, lazyRecord, markdownToPlain } from '@/shell';
import type { BadgeTone } from '@/ui';
import { taskLinkMessages } from './link.messages';
import { tasksMessages } from './messages';
import type { TaskActivity, TaskAgentRun } from './types';

const { t } = tasksMessages;

export const PRIORITIES: TaskPriority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export const PRIORITY_LABEL: Readonly<Record<TaskPriority, string>> = lazyRecord(PRIORITIES, (p) => t(`priority.${p}`));

export const SOURCE_LABEL: Record<TaskSourceKind, string> = {
  hive: 'Hive5',
  linear: 'Linear',
  sentry: 'Sentry',
  github: 'GitHub',
};

export const RUN_STATUS_LABEL: Readonly<Record<RunStatus, string>> = lazyRecord(RUN_STATUSES, (s) => t(`runStatus.${s}`));

const WORKFLOW_STATUSES = ['pending', 'running', 'blocked', 'succeeded', 'failed', 'cancelled'] as const;
export const WORKFLOW_STATUS_LABEL: Readonly<Record<string, string>> = lazyRecord(WORKFLOW_STATUSES, (s) => t(`workflowStatus.${s}`));

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = (Date.parse(iso) - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return t('justNow');
  if (abs < 3600) return formatRelative(Math.round(diff / 60), 'minute');
  if (abs < 86_400) return formatRelative(Math.round(diff / 3600), 'hour');
  if (abs < 7 * 86_400) return formatRelative(Math.round(diff / 86_400), 'day');
  return formatDateParts(iso, { day: 'numeric', month: 'short', year: abs > 300 * 86_400 ? 'numeric' : undefined });
}

export function formatDate(iso: string): string {
  return formatDateParts(iso, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dateInputValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : '';
}
export function dateFromInput(value: string): string | null {
  return value ? new Date(`${value}T00:00:00.000Z`).toISOString() : null;
}

export function isOverdue(iso: string | null, now = Date.now()): boolean {
  return !!iso && Date.parse(iso) + 86_400_000 < now;
}

export interface LinkView {
  label: string;
  detail?: string;
  state?: { label: string; tone: BadgeTone; waits?: true };
  to?: string;
  href?: string;
}

const LINKED_RUN_TONE: Record<WorkflowRunStatus, BadgeTone> = { pending: 'neutral', running: 'working', blocked: 'waiting', succeeded: 'success', failed: 'danger', cancelled: 'neutral' };

function linkedRunState({ runStatus, onHold }: TaskLinkInfo): LinkView['state'] {
  if (!runStatus) return undefined;
  if (runStatus !== 'blocked') return { label: WORKFLOW_STATUS_LABEL[runStatus] ?? runStatus, tone: LINKED_RUN_TONE[runStatus] };
  return onHold ? { label: taskLinkMessages.t('runOnHold'), tone: 'warning' } : { label: taskLinkMessages.t('runWaiting'), tone: 'waiting', waits: true };
}

function named(info: TaskLinkInfo | undefined, kind: string): Pick<LinkView, 'label' | 'detail' | 'state'> {
  if (!info) return { label: kind };
  const state = linkedRunState(info);
  const title = markdownToPlain(info.title);
  return { label: info.author ? `${info.author}: ${title}` : title, detail: kind, ...(state ? { state } : {}) };
}

export function linkView(link: TaskLink, linkInfo: Record<string, TaskLinkInfo> = {}): LinkView {
  switch (link.kind) {
    case 'message':
      return { ...named(linkInfo[link.messageId], taskLinkMessages.t('message')), to: `/chat/${link.channelId}?message=${link.messageId}` };
    case 'workflow_run':
      return { ...named(linkInfo[link.runId], taskLinkMessages.t('workflowRun')), to: `/workflows/runs/${link.runId}` };
    case 'knowledge':
      return { ...named(linkInfo[link.docId], taskLinkMessages.t('knowledge')), to: `/knowledge/doc/${link.docId}` };
    case 'url':
      return { label: link.title || link.url.replace(/^https?:\/\//, ''), href: link.url };
  }
}

const FIELDS = ['title', 'description', 'dueAt', 'links'] as const;
const FIELD_LABEL: Readonly<Record<string, string>> = lazyRecord(FIELDS, (f) => t(`field.${f}`));

export function activityText(a: TaskActivity, resolveName: (kind: 'user' | 'agent', id: string) => string): string {
  const d = a.data as Record<string, unknown>;
  const actorName = (v: unknown) => {
    const x = v as { kind?: 'user' | 'agent'; id?: string } | null;
    return x && x.kind && x.id ? resolveName(x.kind, x.id) : t('activity.nobody');
  };
  const fromLinear = d['origin'] === 'linear' ? t('activity.fromLinear') : '';
  switch (a.kind) {
    case 'created':
      return d['source'] && d['source'] !== 'hive' ? t('activity.createdFrom', { source: SOURCE_LABEL[d['source'] as TaskSourceKind] ?? String(d['source']) }) : t('activity.created');
    case 'updated':
      return t('activity.updated', { fields: ((d['fields'] as string[] | undefined) ?? []).map((f) => FIELD_LABEL[f] ?? f).join(', ') }) + fromLinear;
    case 'status_changed':
      return t('activity.moved', { from: String(d['fromName'] ?? d['from']), to: String(d['toName'] ?? d['to']) }) + fromLinear;
    case 'assigned':
      return (d['to'] ? t('activity.assigned', { name: actorName(d['to']) }) : t('activity.unassigned')) + fromLinear;
    case 'priority_changed':
      return t('activity.priority', { priority: PRIORITY_LABEL[d['to'] as TaskPriority] ?? String(d['to']) }) + fromLinear;
    case 'labels_changed': {
      const added = (d['added'] as string[] | undefined) ?? [];
      const removed = (d['removed'] as string[] | undefined) ?? [];
      const parts = [added.length ? t('activity.labelsAdded', { labels: added.join(', ') }) : '', removed.length ? t('activity.labelsRemoved', { labels: removed.join(', ') }) : ''].filter(Boolean);
      return parts.join('; ') + fromLinear;
    }
    case 'commented':
      return t('activity.commented');
    case 'agent_run_started':
      return t('activity.agentStarted', { agent: String(d['agentName'] ?? '') }).trim();
    case 'agent_run_finished': {
      const status = RUN_STATUS_LABEL[d['status'] as RunStatus] ?? String(d['status']);
      return d['error'] ? t('activity.agentFinishedError', { status, error: String(d['error']) }) : t('activity.agentFinished', { status });
    }
    case 'workflow_started':
      return d['error'] ? t('activity.workflowFailed', { error: String(d['error']) }) : t('activity.workflowStarted');
    case 'workflow_finished':
      return t('activity.workflowFinished', { status: WORKFLOW_STATUS_LABEL[String(d['status'])] ?? String(d['status']) });
    case 'linear_synced':
      return t('activity.linearSynced', { identifier: String(d['identifier'] ?? '') });
    case 'linear_pushed':
      return t('activity.linearPushed', { state: String(d['stateName'] ?? '') });
    case 'linear_push_failed':
      return t('activity.linearPushFailed', { error: String(d['error'] ?? '') });
    case 'linear_removed':
      return t('activity.linearRemoved');
    case 'repo_changed':
      return d['to'] ? t('activity.repoSet', { repo: String(d['toName'] ?? d['to']) }) : d['fromName'] ? t('activity.repoRemovedNamed', { repo: String(d['fromName']) }) : t('activity.repoRemoved');
    case 'board_changed':
      return t('activity.boardMoved', { from: String(d['fromName'] ?? d['from']), to: String(d['toName'] ?? d['to']) });
    default:
      return a.kind;
  }
}

export type CardLiveTone = 'waiting' | 'working';

export function cardLive(task: Pick<Task, 'context'>): { tone: CardLiveTone; agentName?: string } | null {
  const runs = (task.context['agentRuns'] as TaskAgentRun[] | undefined) ?? [];
  if (runs.some((r) => r.status === 'blocked')) return { tone: 'waiting' };
  const working = runs.findLast((r) => r.status === 'running' || r.status === 'queued');
  if (working) return { tone: 'working', agentName: working.agentName };
  return null;
}

export const RUN_STATUS_TONE: Readonly<Record<RunStatus, BadgeTone>> = {
  queued: 'working',
  running: 'working',
  blocked: 'waiting',
  waiting_for_runner: 'idle',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'idle',
};
