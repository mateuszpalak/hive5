import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { JsonObject } from '@hive/contracts';
import { defineTool, type ActionDefinition, type AppContext, type ToolDefinition } from '@hive/plugin-sdk';
import { LinearClient, LinearError } from './client.ts';
import { priorityToLinear } from './mapping.ts';
import { parseTeams, type LinearSettings } from './settings.ts';
import type { ActionCheck } from './extensions.ts';
import type { LinearIssueSnapshot } from './types.ts';

export function clientFor(ctx: AppContext<LinearSettings>): LinearClient {
  return new LinearClient(ctx.settings.apiKey, ctx.fetch);
}

const priorityInput = z
  .union([z.enum(['none', 'low', 'medium', 'high', 'urgent']), z.number().int().min(0).max(4)])
  .describe('Priority: none/low/medium/high/urgent or 0-4 (0 none, 1 urgent, 4 low)');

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
  id: z.string().min(1).describe('ID or identifier of the issue, for example ENG-123'),
  title: z.string().min(1).max(500).optional(),
  description: z.string().max(100_000).optional(),
  state: z.string().min(1).optional().describe('Name of the team workflow state, for example "In Progress"'),
  priority: priorityInput.optional(),
  assigneeEmail: z.string().email().nullable().optional().describe('E-mail of the person in Linear; null removes the assignee'),
  addLabels: z.array(z.string().min(1)).max(20).optional().describe('Names of the labels to add'),
});

/** Shared implementation of linear_update_issue and the linear.update action. */
export async function updateIssue(ctx: AppContext<LinearSettings>, input: z.infer<typeof updateIssueInput>): Promise<LinearIssueSnapshot> {
  const client = clientFor(ctx);
  const issue = await client.getIssue(input.id);
  if (!issue) throw new LinearError('not_found', `Issue ${input.id} not found`);
  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch['title'] = input.title;
  if (input.description !== undefined) patch['description'] = input.description;
  if (input.priority !== undefined) patch['priority'] = toLinearPriority(input.priority);
  if (input.state !== undefined) {
    if (!issue.team) throw new LinearError('bad_request', 'The issue has no team, so the state cannot be changed');
    const states = await client.teamStates(issue.team.id);
    const state = states.find((s) => s.name.toLowerCase() === input.state!.toLowerCase());
    if (!state) throw new LinearError('bad_request', `Unknown state "${input.state}". Available: ${states.map((s) => s.name).join(', ')}`);
    patch['stateId'] = state.id;
  }
  if (input.assigneeEmail !== undefined) {
    if (input.assigneeEmail === null) patch['assigneeId'] = null;
    else {
      const user = await client.findUserByEmail(input.assigneeEmail);
      if (!user) throw new LinearError('bad_request', `No Linear user with the address ${input.assigneeEmail}`);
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

export async function commentOnIssue(ctx: AppContext<LinearSettings>, id: string, body: string, commentId?: string): Promise<{ id: string; url: string | null; issue: string }> {
  const client = clientFor(ctx);
  const issue = await client.getIssue(id);
  if (!issue) throw new LinearError('not_found', `Issue ${id} not found`);
  const comment = await client.createComment(issue.id, body, commentId);
  return { ...comment, issue: issue.identifier };
}

const errorResult = (err: unknown) => ({ content: err instanceof Error ? err.message : String(err), isError: true });

export function linearTools(ctx: AppContext<LinearSettings>): ToolDefinition[] {
  return [
    defineTool({
      name: 'linear_get_issue',
      description: 'Fetches a Linear issue (title, description, state, labels, assignee) with its latest comments.',
      readOnly: true,
      inputSchema: z.object({
        id: z.string().min(1).describe('ID or identifier of the issue, for example ENG-123'),
        comments: z.boolean().default(true).describe('Include the latest comments'),
      }),
      async handler(input) {
        try {
          const client = clientFor(ctx);
          const issue = await client.getIssue(input.id);
          if (!issue) return { content: `Issue ${input.id} not found`, isError: true };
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
      description: 'Searches the Linear issues of the configured team by text in the title or description.',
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
      description: 'Updates a Linear issue: title, description, state (name), priority, assignee (e-mail), adds labels.',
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
      description: 'Adds a comment (markdown) to a Linear issue.',
      inputSchema: z.object({ id: z.string().min(1).describe('ID or identifier of the issue'), body: z.string().min(1).max(50_000) }),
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

const idempotencyKeyInput = z.string().min(1).max(300).optional().describe('Idempotency key (set by Hive5)');

export const createIssueInput = z.object({
  title: z.string().min(1).max(500),
  description: z.string().max(100_000).default(''),
  team: z.string().min(1).optional().describe('Team key or ID; default: the first one from the settings'),
  priority: priorityInput.optional(),
  state: z.string().optional(),
  idempotencyKey: idempotencyKeyInput,
});

export const commentInput = z.object({ id: z.string().min(1), body: z.string().min(1).max(50_000), idempotencyKey: idempotencyKeyInput });

/**
 * Deterministic UUID (v4 layout) for an idempotency key: Linear accepts client-chosen ids on
 * create, so a repeated call cannot create a second comment/issue and a lookup by id tells
 * whether the first one happened.
 */
export function stableUuid(idempotencyKey: string, kind: 'comment' | 'issue'): string {
  const h = createHash('sha256').update(`hive:${kind}:${idempotencyKey}`).digest('hex');
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Linear rejects a duplicate client id - the earlier call succeeded. */
function isDuplicateId(err: unknown): boolean {
  return err instanceof LinearError && /already exists|duplicate|unique/i.test(err.message);
}

/** Workflow `action` nodes. */
export const linearActions: Record<string, ActionDefinition<LinearSettings>> = {
  'linear.update': {
    description: 'Updates a Linear issue (title, description, state, priority, assignee, labels).',
    inputSchema: updateIssueInput,
    async run(ctx, input: z.infer<typeof updateIssueInput>) {
      return issueSummary(await updateIssue(ctx, input));
    },
  },
  'linear.comment': {
    description: 'Adds a comment to a Linear issue.',
    inputSchema: commentInput,
    async run(ctx, input: z.infer<typeof commentInput>) {
      const commentId = input.idempotencyKey ? stableUuid(input.idempotencyKey, 'comment') : undefined;
      try {
        const res = await commentOnIssue(ctx, input.id, input.body, commentId);
        return { commentId: res.id, url: res.url, issue: res.issue };
      } catch (err) {
        if (!commentId || !isDuplicateId(err)) throw err;
        const existing = await clientFor(ctx).getComment(commentId);
        if (!existing) throw err;
        return { commentId: existing.id, url: existing.url, issue: existing.issueIdentifier ?? input.id };
      }
    },
  },
  'linear.create_issue': {
    description: 'Creates a new issue in Linear.',
    inputSchema: createIssueInput,
    async run(ctx, input: z.infer<typeof createIssueInput>) {
      const client = clientFor(ctx);
      const { ids, keys } = parseTeams(input.team ?? ctx.settings.team);
      const teamRef = ids[0] ?? keys[0];
      if (!teamRef) throw new LinearError('bad_request', 'No Linear team');
      const teamId = await client.resolveTeamId(teamRef);
      if (!teamId) throw new LinearError('bad_request', `Unknown Linear team: ${teamRef}`);
      const issueId = input.idempotencyKey ? stableUuid(input.idempotencyKey, 'issue') : undefined;
      const payload: Record<string, unknown> = { teamId, title: input.title, description: input.description, ...(issueId ? { id: issueId } : {}) };
      if (input.priority !== undefined) payload['priority'] = toLinearPriority(input.priority);
      if (input.state) {
        const state = (await client.teamStates(teamId)).find((s) => s.name.toLowerCase() === input.state!.toLowerCase());
        if (state) payload['stateId'] = state.id;
      }
      try {
        return issueSummary(await client.createIssue(payload));
      } catch (err) {
        if (!issueId || !isDuplicateId(err)) throw err;
        const existing = await client.getIssue(issueId);
        if (!existing) throw err;
        return issueSummary(existing);
      }
    },
  },
};

/** Crash recovery: did the action attempt with this key already happen? */
export const linearActionChecks: Record<string, ActionCheck<LinearSettings>> = {
  // setting the same fields again is harmless
  'linear.update': { check: async () => ({ status: 'not_found' }) },
  'linear.comment': {
    async check(ctx, raw, key) {
      commentInput.parse(raw);
      const comment = await clientFor(ctx).getComment(stableUuid(key, 'comment'));
      return comment ? { status: 'found', output: { commentId: comment.id, url: comment.url, issue: comment.issueIdentifier ?? String(raw['id']) } } : { status: 'not_found' };
    },
  },
  'linear.create_issue': {
    async check(ctx, raw, key) {
      createIssueInput.parse(raw);
      const issue = await clientFor(ctx).getIssue(stableUuid(key, 'issue'));
      return issue ? { status: 'found', output: issueSummary(issue) } : { status: 'not_found' };
    },
  },
};
