import type { HiveTaskPriority, LinearIssueSnapshot, LinearState, LinearTaskFields } from './types.ts';
import { parsePairs, type LinearSettings } from './settings.ts';

/** Linear priority (0 none, 1 urgent, 2 high, 3 medium, 4 low) → Hive priority. */
export function priorityFromLinear(p: number | null | undefined): HiveTaskPriority {
  switch (p) {
    case 1:
      return 'urgent';
    case 2:
      return 'high';
    case 3:
      return 'medium';
    case 4:
      return 'low';
    default:
      return 'none';
  }
}

export function priorityToLinear(p: HiveTaskPriority | string): number {
  switch (p) {
    case 'urgent':
      return 1;
    case 'high':
      return 2;
    case 'medium':
      return 3;
    case 'low':
      return 4;
    default:
      return 0;
  }
}

const REVIEW_RE = /review|przegl|qa\b|testing|verify|weryfik/i;

const norm = (s: string) => s.trim().toLowerCase();

/** Linear workflow state → Hive column key (default columns), honouring the statusMapping setting. */
export function statusFromLinear(state: LinearState | null, statusMapping = ''): string {
  if (!state) return 'backlog';
  const override = parsePairs(statusMapping).find((p) => norm(p.from) === norm(state.name));
  if (override) return override.to;
  switch (state.type) {
    case 'triage':
    case 'backlog':
      return 'backlog';
    case 'unstarted':
      return 'todo';
    case 'started':
      return REVIEW_RE.test(state.name) ? 'in_review' : 'in_progress';
    case 'completed':
    case 'canceled':
      return 'done';
    default:
      return 'backlog';
  }
}

/**
 * Hive column → Linear workflow state of the issue's team.
 * Order: explicit statusMapping (reverse), state named like the column, then by state type.
 */
export function stateForStatus(states: LinearState[], status: string, columnName: string, statusMapping = ''): LinearState | null {
  if (states.length === 0) return null;
  const byName = (name: string) => states.find((s) => norm(s.name) === norm(name)) ?? null;
  for (const pair of parsePairs(statusMapping)) {
    if (norm(pair.to) === norm(status)) {
      const s = byName(pair.from);
      if (s) return s;
    }
  }
  const named = byName(columnName) ?? byName(status.replace(/_/g, ' '));
  if (named) return named;
  const sorted = [...states].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const ofType = (...types: string[]) => sorted.filter((s) => types.includes(s.type));
  switch (status) {
    case 'backlog':
      return ofType('backlog')[0] ?? ofType('triage')[0] ?? ofType('unstarted')[0] ?? null;
    case 'todo':
      return ofType('unstarted')[0] ?? null;
    case 'in_progress': {
      const started = ofType('started');
      return started.find((s) => !REVIEW_RE.test(s.name)) ?? started[0] ?? null;
    }
    case 'in_review': {
      const started = ofType('started');
      return started.find((s) => REVIEW_RE.test(s.name)) ?? started.at(-1) ?? null;
    }
    case 'done':
      return ofType('completed')[0] ?? null;
    default:
      return null;
  }
}

/**
 * Candidate Hive project references for an issue (slugs or ids, most specific first), from the
 * projectMapping setting ("Linear project or team => hive-slug") and defaultProject.
 */
export function projectRefsFor(issue: LinearIssueSnapshot, settings: Pick<LinearSettings, 'projectMapping' | 'defaultProject'>): string[] {
  const pairs = parsePairs(settings.projectMapping);
  const refs: string[] = [];
  const add = (v: string | undefined) => {
    if (v && !refs.includes(v)) refs.push(v);
  };
  const match = (candidate: string | undefined | null) => {
    if (!candidate) return;
    for (const p of pairs) if (norm(p.from) === norm(candidate)) add(p.to);
  };
  match(issue.project?.id);
  match(issue.project?.name);
  match(issue.team?.id);
  match(issue.team?.key);
  match(issue.team?.name);
  for (const p of pairs) if (p.from === '*') add(p.to);
  add(settings.defaultProject || undefined);
  return refs;
}

export function toTaskFields(issue: LinearIssueSnapshot, settings: LinearSettings): LinearTaskFields {
  return {
    externalId: issue.id,
    identifier: issue.identifier,
    url: issue.url,
    title: issue.title.slice(0, 500) || issue.identifier,
    description: issue.description,
    status: statusFromLinear(issue.state, settings.statusMapping),
    stateName: issue.state?.name ?? null,
    priority: priorityFromLinear(issue.priority),
    labels: [...new Set(issue.labels.map((l) => l.trim()).filter(Boolean))],
    dueAt: issue.dueDate ? new Date(`${issue.dueDate.slice(0, 10)}T00:00:00.000Z`).toISOString() : null,
    assigneeEmail: issue.assignee?.email ?? null,
    projectRefs: projectRefsFor(issue, settings),
    teamId: issue.team?.id ?? null,
    teamKey: issue.team?.key ?? null,
    linearProjectId: issue.project?.id ?? null,
    updatedAt: issue.updatedAt,
    archived: issue.archivedAt !== null,
  };
}
