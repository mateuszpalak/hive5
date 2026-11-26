import { z } from 'zod';
import type { JsonObject } from '@hive/contracts';
import { defineTool, type ActionDefinition, type AppContext, type ToolDefinition } from '@hive/plugin-sdk';
import { LinearClient, LinearError } from './client.ts';
import { priorityToLinear } from './mapping.ts';
import { parseTeams, type LinearSettings } from './settings.ts';
import type { LinearIssueSnapshot } from './types.ts';

export function clientFor(ctx: AppContext<LinearSettings>): LinearClient {
  return new LinearClient(ctx.settings.apiKey, ctx.fetch);
}

const priorityInput = z
  .union([z.enum(['none', 'low', 'medium', 'high', 'urgent']), z.number().int().min(0).max(4)])
  .describe('Priorytet: none/low/medium/high/urgent albo 0-4 (0 brak, 1 pilny, 4 niski)');

const toLinearPriority = (p: z.infer<typeof priorityInput>) => (typeof p === 'number' ? p : priorityToLinear(p));

export function issueSummary(issue: LinearIssueSnapshot): JsonObject {
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    url: issue.url,
    state: issue.state?.name ?? null,
    stateType: issue.state?.type ?? null,
    priority: issue.priority,
    team: issue.team?.key ?? null,
    project: issue.project?.name ?? null,
    labels: issue.labels,
    assignee: issue.assignee ? { name: issue.assignee.name, email: issue.assignee.email } : null,
    dueDate: issue.dueDate,
    updatedAt: issue.updatedAt,
  };
}

export const updateIssueInput = z.object({
  id: z.string().min(1).describe('ID lub identyfikator zgłoszenia, np. ENG-123'),
  title: z.string().min(1).max(500).optional(),
  description: z.string().max(100_000).optional(),
  state: z.string().min(1).optional().describe('Nazwa stanu workflow zespołu, np. "In Progress"'),
  priority: priorityInput.optional(),
  assigneeEmail: z.string().email().nullable().optional().describe('E-mail osoby w Linear; null usuwa przypisanie'),
  addLabels: z.array(z.string().min(1)).max(20).optional().describe('Nazwy etykiet do dodania'),
});

/** Shared implementation of linear_update_issue and the linear.update action. */
export async function updateIssue(ctx: AppContext<LinearSettings>, input: z.infer<typeof updateIssueInput>): Promise<LinearIssueSnapshot> {
  const client = clientFor(ctx);
  const issue = await client.getIssue(input.id);
  if (!issue) throw new LinearError('not_found', `Nie znaleziono zgłoszenia ${input.id}`);
  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch['title'] = input.title;
  if (input.description !== undefined) patch['description'] = input.description;
  if (input.priority !== undefined) patch['priority'] = toLinearPriority(input.priority);
  if (input.state !== undefined) {
    if (!issue.team) throw new LinearError('bad_request', 'Zgłoszenie nie ma zespołu — nie można zmienić stanu');
    const states = await client.teamStates(issue.team.id);
    const state = states.find((s) => s.name.toLowerCase() === input.state!.toLowerCase());
    if (!state) throw new LinearError('bad_request', `Nieznany stan "${input.state}". Dostępne: ${states.map((s) => s.name).join(', ')}`);
    patch['stateId'] = state.id;
  }
  if (input.assigneeEmail !== undefined) {
    if (input.assigneeEmail === null) patch['assigneeId'] = null;
    else {
      const user = await client.findUserByEmail(input.assigneeEmail);
      if (!user) throw new LinearError('bad_request', `Brak użytkownika Linear z adresem ${input.assigneeEmail}`);
      patch['assigneeId'] = user.id;
    }
  }
  if (input.addLabels?.length && issue.team) {
    const labels = await client.teamLabels(issue.team.id);
    const wanted = input.addLabels.map((l) => l.toLowerCase());
    const found = labels.filter((l) => wanted.includes(l.name.toLowerCase()));
    if (found.length) patch['addedLabelIds'] = found.map((l) => l.id);
  }
  if (Object.keys(patch).length === 0) return issue;
  return client.updateIssue(issue.id, patch);
}

export async function commentOnIssue(ctx: AppContext<LinearSettings>, id: string, body: string): Promise<{ id: string; url: string | null; issue: string }> {
  const client = clientFor(ctx);
  const issue = await client.getIssue(id);
  if (!issue) throw new LinearError('not_found', `Nie znaleziono zgłoszenia ${id}`);
  const comment = await client.createComment(issue.id, body);
  return { ...comment, issue: issue.identifier };
}

const errorResult = (err: unknown) => ({ content: err instanceof Error ? err.message : String(err), isError: true });

export function linearTools(ctx: AppContext<LinearSettings>): ToolDefinition[] {
  return [
    defineTool({
      name: 'linear_get_issue',
      description: 'Pobiera zgłoszenie Linear (tytuł, opis, stan, etykiety, przypisanie) wraz z ostatnimi komentarzami.',
      readOnly: true,
      inputSchema: z.object({
        id: z.string().min(1).describe('ID lub identyfikator zgłoszenia, np. ENG-123'),
        comments: z.boolean().default(true).describe('Dołącz ostatnie komentarze'),
      }),
      async handler(input) {
        try {
          const client = clientFor(ctx);
          const issue = await client.getIssue(input.id);
          if (!issue) return { content: `Nie znaleziono zgłoszenia ${input.id}`, isError: true };
          const comments = input.comments ? await client.issueComments(issue.id) : [];
          return {
            content: {
              ...issueSummary(issue),
              description: issue.description,
              comments: comments.map((c) => ({ author: c.user?.name ?? null, body: c.body, createdAt: c.createdAt })),
            },
          };
        } catch (err) {
          return errorResult(err);
        }
      },
    }),
    defineTool({
      name: 'linear_search_issues',
      description: 'Wyszukuje zgłoszenia Linear skonfigurowanego zespołu po tekście w tytule lub opisie.',
      readOnly: true,
      inputSchema: z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(50).default(10) }),
      async handler(input) {
        try {
          const issues = await clientFor(ctx).searchIssues(ctx.settings.team, input.query, input.limit);
          return { content: issues.map(issueSummary) };
        } catch (err) {
          return errorResult(err);
        }
      },
    }),
    defineTool({
      name: 'linear_update_issue',
      description: 'Aktualizuje zgłoszenie Linear: tytuł, opis, stan (nazwa), priorytet, przypisanie (e-mail), dodaje etykiety.',
      inputSchema: updateIssueInput,
      async handler(input) {
        try {
          const issue = await updateIssue(ctx, input);
          return { content: issueSummary(issue) };
        } catch (err) {
          return errorResult(err);
        }
      },
    }),
    defineTool({
      name: 'linear_comment',
      description: 'Dodaje komentarz (markdown) do zgłoszenia Linear.',
      inputSchema: z.object({ id: z.string().min(1).describe('ID lub identyfikator zgłoszenia'), body: z.string().min(1).max(50_000) }),
      async handler(input) {
        try {
          const res = await commentOnIssue(ctx, input.id, input.body);
          return { content: { commentId: res.id, url: res.url, issue: res.issue } };
        } catch (err) {
          return errorResult(err);
        }
      },
    }),
  ];
}

const createIssueInput = z.object({
  title: z.string().min(1).max(500),
  description: z.string().max(100_000).default(''),
  team: z.string().min(1).optional().describe('Klucz lub ID zespołu; domyślnie pierwszy z ustawień'),
  priority: priorityInput.optional(),
  state: z.string().optional(),
});

/** Workflow `action` nodes. */
export const linearActions: Record<string, ActionDefinition<LinearSettings>> = {
  'linear.update': {
    description: 'Aktualizuje zgłoszenie Linear (tytuł, opis, stan, priorytet, przypisanie, etykiety).',
    inputSchema: updateIssueInput,
    async run(ctx, input: z.infer<typeof updateIssueInput>) {
      return issueSummary(await updateIssue(ctx, input));
    },
  },
  'linear.comment': {
    description: 'Dodaje komentarz do zgłoszenia Linear.',
    inputSchema: z.object({ id: z.string().min(1), body: z.string().min(1).max(50_000) }),
    async run(ctx, input: { id: string; body: string }) {
      const res = await commentOnIssue(ctx, input.id, input.body);
      return { commentId: res.id, url: res.url, issue: res.issue };
    },
  },
  'linear.create_issue': {
    description: 'Tworzy nowe zgłoszenie w Linear.',
    inputSchema: createIssueInput,
    async run(ctx, input: z.infer<typeof createIssueInput>) {
      const client = clientFor(ctx);
      const { ids, keys } = parseTeams(input.team ?? ctx.settings.team);
      const teamRef = ids[0] ?? keys[0];
      if (!teamRef) throw new LinearError('bad_request', 'Brak zespołu Linear');
      const teamId = await client.resolveTeamId(teamRef);
      if (!teamId) throw new LinearError('bad_request', `Nieznany zespół Linear: ${teamRef}`);
      const payload: Record<string, unknown> = { teamId, title: input.title, description: input.description };
      if (input.priority !== undefined) payload['priority'] = toLinearPriority(input.priority);
      if (input.state) {
        const state = (await client.teamStates(teamId)).find((s) => s.name.toLowerCase() === input.state!.toLowerCase());
        if (state) payload['stateId'] = state.id;
      }
      return issueSummary(await client.createIssue(payload));
    },
  },
};
