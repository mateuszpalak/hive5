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

const LABEL_PREFIX_RE = /^\s*(?:label|etykieta)\s*:\s*/i;

/**
 * Mapping pairs with an optional `label:` / `etykieta:` prefix on the left side. The prefix is
 * taken off before the pair is parsed, because `:` is also a pair separator.
 */
export function parseMapping(input: string): { from: string; to: string; label: boolean }[] {
  const out: { from: string; to: string; label: boolean }[] = [];
  for (const raw of input.split(/[\n,;]+/)) {
    const label = LABEL_PREFIX_RE.test(raw);
    for (const p of parsePairs(label ? raw.replace(LABEL_PREFIX_RE, '') : raw)) out.push({ ...p, label });
  }
  return out;
}

/**
 * Candidate Hive project references for an issue (slugs, ids or `slug/board`, most specific
 * first) from the projectMapping setting. D36: one Linear team may serve several Hive5 projects;
 * then the Linear project or a label decides, so the order is Linear project, label
 * (`label:Name` or `etykieta:Name`), team. `fallback` holds the `*` mapping and defaultProject.
 */
export function projectRefsSplit(
  issue: LinearIssueSnapshot,
  settings: Pick<LinearSettings, 'projectMapping' | 'defaultProject'>,
): { mapped: string[]; fallback: string[] } {
  const pairs = parseMapping(settings.projectMapping);
  const labelPairs = pairs.filter((p) => p.label);
  const plainPairs = pairs.filter((p) => !p.label);
  const mapped: string[] = [];
  const add = (list: string[], v: string | undefined) => {
    if (v && !list.includes(v)) list.push(v);
  };
  const match = (list: { from: string; to: string }[], candidate: string | undefined | null) => {
    if (!candidate) return;
    for (const p of list) if (norm(p.from) === norm(candidate)) add(mapped, p.to);
  };
  match(plainPairs, issue.project?.id);
  match(plainPairs, issue.project?.name);
  for (const label of issue.labels) match(labelPairs, label);
  match(plainPairs, issue.team?.id);
  match(plainPairs, issue.team?.key);
  match(plainPairs, issue.team?.name);
  const fallback: string[] = [];
  for (const p of plainPairs) if (p.from === '*') add(fallback, p.to);
  add(fallback, settings.defaultProject || undefined);
  return { mapped, fallback: fallback.filter((r) => !mapped.includes(r)) };
}

export function projectRefsFor(issue: LinearIssueSnapshot, settings: Pick<LinearSettings, 'projectMapping' | 'defaultProject'>): string[] {
  const { mapped, fallback } = projectRefsSplit(issue, settings);
  return [...mapped, ...fallback];
}

/** PLQ-456: repository references from repoMapping („etykieta => repozytorium”), in label order. */
export function repoRefsFor(issue: LinearIssueSnapshot, repoMapping: string): string[] {
  const pairs = parseMapping(repoMapping);
  const refs: string[] = [];
  for (const label of issue.labels) for (const p of pairs) if (norm(p.from) === norm(label) && !refs.includes(p.to)) refs.push(p.to);
  return refs;
}

function refsOf(issue: LinearIssueSnapshot, settings: LinearSettings): Pick<LinearTaskFields, 'projectRefs' | 'mappedProjectRefs' | 'fallbackProjectRefs' | 'repoRefs'> {
  const { mapped, fallback } = projectRefsSplit(issue, settings);
  return { projectRefs: [...mapped, ...fallback], mappedProjectRefs: mapped, fallbackProjectRefs: fallback, repoRefs: repoRefsFor(issue, settings.repoMapping ?? '') };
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
    ...refsOf(issue, settings),
    teamId: issue.team?.id ?? null,
    teamKey: issue.team?.key ?? null,
    linearProjectId: issue.project?.id ?? null,
    updatedAt: issue.updatedAt,
    archived: issue.archivedAt !== null,
  };
}
