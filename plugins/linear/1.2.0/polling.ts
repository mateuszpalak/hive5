import type { JsonObject } from '@hive/contracts';
import type { AppPoller } from './extensions.ts';
import type { LinearSettings } from './settings.ts';
import { clientFor } from './tools.ts';
import type { LinearIssueSnapshot } from './types.ts';

/**
 * De-duplication key of an issue event — identical for webhook deliveries and polling, so an
 * update seen through both channels fires automations once.
 */
export function issueDedupeKey(issueId: string, action: string, updatedAt: string | null): string {
  return action === 'create' ? `linear:issue:${issueId}:create` : `linear:issue:${issueId}:${action}:${updatedAt ?? ''}`;
}

/** Automation payload of a polled issue, shaped like the webhook payload (`data` = issue fields). */
export function polledIssuePayload(issue: LinearIssueSnapshot, action: 'create' | 'update'): JsonObject {
  const data: JsonObject = {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    description: issue.description,
    priority: issue.priority,
    url: issue.url,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    dueDate: issue.dueDate,
    state: issue.state ? { id: issue.state.id, name: issue.state.name, type: issue.state.type } : null,
    team: issue.team ? { id: issue.team.id, key: issue.team.key, name: issue.team.name } : null,
    project: issue.project ? { id: issue.project.id, name: issue.project.name } : null,
    labels: issue.labels.map((name) => ({ name })),
    assignee: issue.assignee ? { id: issue.assignee.id, name: issue.assignee.name, email: issue.assignee.email } : null,
  };
  return {
    action,
    type: 'Issue',
    url: issue.url,
    data,
    issue: { id: issue.id, identifier: issue.identifier, title: issue.title, url: issue.url, state: issue.state?.name ?? null },
    via: 'poll',
    external: { kind: 'linear', id: issue.identifier, url: issue.url },
    dedupeKey: issueDedupeKey(issue.id, action, issue.updatedAt),
  };
}

const MAX_PAGES = 10;

export const linearPollers: Record<string, AppPoller<LinearSettings>> = {
  issues: {
    description: 'Nowe i zmienione zgłoszenia zespołu Linear',
    events: ['issue.created', 'issue.updated'],
    defaultIntervalSeconds: 300,
    async poll(ctx, { cursor }) {
      const since = cursor && !Number.isNaN(Date.parse(cursor)) ? cursor : null;
      if (!since) {
        // baseline: existing issues are not "new"
        return { events: [], cursor: new Date().toISOString() };
      }
      const client = clientFor(ctx);
      const issues: LinearIssueSnapshot[] = [];
      let after: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await client.listIssues(ctx.settings.team, { updatedSince: since, after, first: 100 });
        issues.push(...res.issues);
        if (!res.hasNextPage || !res.endCursor) break;
        after = res.endCursor;
      }
      let newest = since;
      const events = issues
        .filter((i) => i.updatedAt)
        .sort((a, b) => Date.parse(a.updatedAt!) - Date.parse(b.updatedAt!))
        .map((issue) => {
          if (Date.parse(issue.updatedAt!) > Date.parse(newest)) newest = issue.updatedAt!;
          const created = !!issue.createdAt && Date.parse(issue.createdAt) >= Date.parse(since);
          return created
            ? { event: 'issue.created', payload: polledIssuePayload(issue, 'create') }
            : { event: 'issue.updated', payload: polledIssuePayload(issue, 'update') };
        });
      return { events, cursor: newest };
    },
  },
};
