import {
  dependentsOf,
  WORK_STREAM_LIMITS,
  WORK_STREAM_DEFAULTS,
  type WorkStreamDetail,
  type WorkStreamGroup,
  type WorkStreamLimits,
  type WorkStreamPlanIssue,
  type WorkStreamPlanTask,
  type WorkStreamSummary,
  type WorkStreamTaskView,
} from '@hive/contracts';
import type { BadgeTone } from '@/ui';
import { streamsMessages } from './messages';

const { t } = streamsMessages;

export function streamStatus(s: Pick<WorkStreamSummary, 'status' | 'paused' | 'budgetUsedUp'>, mine: boolean): { tone: BadgeTone; label: string } {
  switch (s.status) {
    case 'planning':
      return { tone: 'working', label: t('status.planning') };
    case 'plan_failed':
      return { tone: 'danger', label: t('status.plan_failed') };
    case 'proposed':
      return { tone: mine ? 'waiting' : 'warning', label: t('status.proposed') };
    case 'running':
      if (s.paused) return { tone: 'idle', label: t('status.paused') };
      return s.budgetUsedUp ? { tone: 'warning', label: t('status.budget') } : { tone: 'working', label: t('status.running') };
    case 'done':
      return { tone: 'success', label: t('status.done') };
    case 'cancelled':
      return { tone: 'idle', label: t('status.cancelled') };
  }
}

export function issueText(issue: WorkStreamPlanIssue): string {
  return t(`issue.${issue.code}`, { task: issue.task ?? '', detail: issue.detail ?? '' }).trim();
}

export function holdText(task: WorkStreamTaskView, titleOf: (key: string) => string): string | null {
  if (!task.hold) return null;
  if (task.hold === 'plan' && task.dependsOn.length) return t('startsAfter', { tasks: task.dependsOn.map(titleOf).join(', ') });
  return t(`hold.${task.hold}`, { tasks: task.waitsFor.map(titleOf).join(', ') });
}

export interface LimitsDraft {
  budgetUsd: string;
  maxStarts: string;
  maxParallel: string;
}

const SPARE_STARTS = 1.5;

export function limitsDraft(stream: Pick<WorkStreamDetail, 'limits' | 'tasks' | 'spend'>): LimitsDraft {
  const waiting = stream.tasks.filter((x) => x.state === 'waiting').length;
  const needed = stream.spend.starts + Math.ceil(waiting * SPARE_STARTS);
  const { limits } = stream;
  return {
    budgetUsd: String(limits?.budgetUsd ?? WORK_STREAM_DEFAULTS.budgetUsd),
    maxStarts: String(Math.min(WORK_STREAM_LIMITS.starts, Math.max(limits?.maxStarts ?? 1, needed, 1))),
    maxParallel: String(limits?.maxParallel ?? WORK_STREAM_DEFAULTS.maxParallel),
  };
}

const whole = (value: string, max: number): number | null => (/^\d+$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= max ? Number(value) : null);

export function parseLimits(draft: LimitsDraft): WorkStreamLimits | null {
  const budgetUsd = Number(draft.budgetUsd.trim().replace(',', '.'));
  const maxStarts = whole(draft.maxStarts, WORK_STREAM_LIMITS.starts);
  const maxParallel = whole(draft.maxParallel, WORK_STREAM_LIMITS.parallel);
  if (!(budgetUsd > 0 && budgetUsd <= WORK_STREAM_LIMITS.budgetUsd) || maxStarts === null || maxParallel === null) return null;
  return { budgetUsd, maxStarts, maxParallel };
}

export function withoutTask(tasks: readonly WorkStreamPlanTask[], key: string): WorkStreamPlanTask[] {
  return tasks.filter((x) => x.key !== key).map((x) => ({ ...x, dependsOn: x.dependsOn.filter((d) => d !== key) }));
}

export function withTask(tasks: readonly WorkStreamPlanTask[], task: WorkStreamPlanTask): WorkStreamPlanTask[] {
  return tasks.some((x) => x.key === task.key) ? tasks.map((x) => (x.key === task.key ? task : x)) : [...tasks, task];
}

export function possibleDependencies(tasks: readonly WorkStreamPlanTask[], key: string | null): WorkStreamPlanTask[] {
  const later = key === null ? [] : [key, ...dependentsOf(tasks, key)];
  return tasks.filter((x) => !later.includes(x.key));
}

const KEY_LENGTH = 24;

export function newTaskKey(title: string, taken: readonly string[]): string {
  const base =
    title
      .normalize('NFD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, KEY_LENGTH)
      .replace(/^-+|-+$/g, '') || 'task';
  for (let n = 1; ; n++) {
    const key = n === 1 ? base : `${base}-${n}`;
    if (!taken.includes(key)) return key;
  }
}

export const isChangeable = (task: WorkStreamTaskView): boolean => task.state === 'waiting' || task.state === 'failed';

export const groupLabel = (group: WorkStreamGroup, mine: boolean): string => t(group === 'needs_you' && !mine ? 'group.needs_payer' : `group.${group}`);
