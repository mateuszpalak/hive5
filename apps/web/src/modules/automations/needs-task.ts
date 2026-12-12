import type { AutomationActionDef, AutomationOptions } from './types';
import type { Draft } from './logic';

export type TaskGap = 'no_task' | 'no_project';

type CreateTaskAction = Extract<AutomationActionDef, { kind: 'create_task' }>;
type WorkflowOption = NonNullable<AutomationOptions['workflows']>[number];
type TaskPrefill = Pick<CreateTaskAction, 'title' | 'description' | 'dedupeKey'>;

const MAX_ACTIONS = 10;

const PREFILL_BY_SOURCE: Readonly<Record<string, TaskPrefill>> = {
  linear: {
    title: '{{trigger.payload.issue.identifier}}: {{trigger.payload.issue.title}}',
    description: '{{trigger.payload.data.description}}\n\nLinear: {{trigger.payload.issue.url}}',
    dedupeKey: 'linear:{{trigger.payload.data.id}}',
  },
  github: {
    title: '{{trigger.payload.repo}}#{{trigger.payload.pr.number}}: {{trigger.payload.pr.title}}',
    description: '{{trigger.payload.pr.body}}\n\nGitHub: {{trigger.payload.pr.url}}',
    dedupeKey: 'github:{{trigger.payload.external.id}}',
  },
  sentry: {
    title: '{{trigger.payload.issue.title}}',
    description: 'Sentry: {{trigger.payload.issue.url}}\n\n- Level: {{trigger.payload.issue.level}}\n- Location: `{{trigger.payload.issue.culprit}}`',
    dedupeKey: 'sentry:{{trigger.payload.issue.id}}',
  },
};

function workflowOf(action: Extract<AutomationActionDef, { kind: 'run_workflow' }>, workflows: readonly WorkflowOption[] | null | undefined): WorkflowOption | undefined {
  return workflows?.find((w) => (action.workflowId ? w.id === action.workflowId : !!action.workflowSlug && w.slug === action.workflowSlug));
}

function isTaskTrigger(draft: Pick<Draft, 'triggerKind' | 'event'>): boolean {
  return draft.triggerKind === 'event' && draft.event.event.trim().startsWith('task.');
}

const LINKED_TASK = /^\{\{\s*actions\.([\w-]+)\.task\.id\s*\}\}$/;

function taskCreatorFor(draft: Draft, index: number, taskId: string): CreateTaskAction | 'other' | null {
  const earlier = draft.actions.slice(0, index).filter((a): a is CreateTaskAction => a.kind === 'create_task');
  if (!taskId) return earlier.at(-1) ?? null;
  const linkedId = LINKED_TASK.exec(taskId)?.[1];
  if (!linkedId) return 'other';
  return earlier.find((a) => a.id === linkedId || String(draft.actions.indexOf(a)) === linkedId) ?? 'other';
}

export function workflowTaskGap(draft: Draft, index: number, workflows: readonly WorkflowOption[] | null | undefined): TaskGap | null {
  const action = draft.actions[index];
  if (action?.kind !== 'run_workflow' || isTaskTrigger(draft)) return null;
  if (!workflowOf(action, workflows)?.needsTask) return null;
  const creator = taskCreatorFor(draft, index, action.taskId?.trim() ?? '');
  if (creator === 'other') return null;
  if (!creator) return 'no_task';
  return creator.projectId.trim() || draft.projectId ? null : 'no_project';
}

export function canAddCreateTask(draft: Pick<Draft, 'actions'>): boolean {
  return draft.actions.length < MAX_ACTIONS;
}

export function createTaskPrefill(draft: Pick<Draft, 'triggerKind' | 'webhook'>): TaskPrefill {
  const fromIntegration = draft.triggerKind === 'webhook' || draft.triggerKind === 'poll' ? PREFILL_BY_SOURCE[draft.webhook.source] : undefined;
  return fromIntegration ?? { title: '{{automation.name}}', description: '' };
}

function freeActionId(actions: readonly AutomationActionDef[]): string {
  const taken = new Set(actions.map((a) => a.id).filter(Boolean));
  if (!taken.has('task')) return 'task';
  let n = 2;
  while (taken.has(`task-${n}`)) n++;
  return `task-${n}`;
}

export function insertCreateTask(draft: Draft, index: number): Draft {
  const target = draft.actions[index];
  if (target?.kind !== 'run_workflow' || !canAddCreateTask(draft)) return draft;
  const id = freeActionId(draft.actions);
  const prefill = createTaskPrefill(draft);
  const createTask: CreateTaskAction = {
    id,
    kind: 'create_task',
    projectId: draft.projectId,
    title: prefill.title,
    description: prefill.description ?? '',
    priority: 'none',
    labels: [],
    ...(prefill.dedupeKey ? { dedupeKey: prefill.dedupeKey } : {}),
  };
  const linked: AutomationActionDef = { ...target, taskId: `{{actions.${id}.task.id}}` };
  return { ...draft, actions: [...draft.actions.slice(0, index), createTask, linked, ...draft.actions.slice(index + 1)] };
}
