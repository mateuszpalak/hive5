import { createHash } from 'node:crypto';
import {
  canInvokeAgent,
  canonicalJson,
  proposedWorkStreamPlanSchema,
  roleAtLeast,
  workStreamLinkIssues,
  workStreamPlanTasksSchema,
  type Agent,
  type Id,
  type ProjectRepo,
  type WorkStreamPlanIssue,
  type WorkStreamPlanTask,
} from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { extractJsonBlock } from '../executors/output.ts';
import type { StreamRow, TaskRow } from './store.ts';

export const planHash = (tasks: readonly WorkStreamPlanTask[]): string => createHash('sha256').update(canonicalJson(tasks)).digest('hex');

export const sameTask = (a: WorkStreamPlanTask | undefined, b: WorkStreamPlanTask | undefined): boolean => a !== undefined && b !== undefined && canonicalJson(a) === canonicalJson(b);

export const isLocked = (row: Pick<TaskRow, 'state'>): boolean => row.state === 'started' || row.state === 'in_review' || row.state === 'done';

export interface PlanScope {
  agents: Agent[];
  repos: ProjectRepo[];
}

export async function agentsForPerson(ctx: ModuleContext, orgId: Id, userId: Id): Promise<Agent[]> {
  const [agents, role] = await Promise.all([ctx.services.get('agents').listAgents(orgId), ctx.identity.getOrgRole(userId, orgId)]);
  if (!role) return [];
  return agents.filter((a) =>
    canInvokeAgent({
      policy: a.invocationPolicy,
      ownerId: a.ownerId ?? a.authorId ?? (roleAtLeast(role, 'admin') ? userId : null),
      callerId: userId,
      callerIsChannelMember: true,
      disabled: !!a.disabledAt,
    }),
  );
}

export async function planScope(ctx: ModuleContext, stream: Pick<StreamRow, 'orgId' | 'projectId' | 'createdBy'>): Promise<PlanScope> {
  const [agents, repos] = await Promise.all([agentsForPerson(ctx, stream.orgId, stream.createdBy), ctx.identity.listProjectRepos(stream.projectId)]);
  return { agents, repos };
}

const issue = (code: WorkStreamPlanIssue['code'], task: string | null, detail: string | null = null): WorkStreamPlanIssue => ({ code, task, detail });

export function planIssues(tasks: readonly WorkStreamPlanTask[], scope: PlanScope): WorkStreamPlanIssue[] {
  const agents = new Set(scope.agents.map((a) => a.id));
  const repos = new Set(scope.repos.map((r) => r.id));
  return [
    ...workStreamLinkIssues(tasks),
    ...tasks.flatMap((t) => {
      const found: WorkStreamPlanIssue[] = [];
      if (!agents.has(t.agentId)) found.push(issue('unknown_agent', t.key));
      if (t.repoId === null ? repos.size > 0 : !repos.has(t.repoId)) found.push(issue(t.repoId === null ? 'repository_needed' : 'unknown_repository', t.key));
      return found;
    }),
  ];
}

export function lockedTaskIssues(before: readonly WorkStreamPlanTask[], rows: readonly TaskRow[], after: readonly WorkStreamPlanTask[]): WorkStreamPlanIssue[] {
  const find = (tasks: readonly WorkStreamPlanTask[], key: string) => tasks.find((t) => t.key === key);
  return rows.filter((r) => isLocked(r) && !sameTask(find(before, r.key), find(after, r.key))).map((r) => issue('locked_task', r.key));
}

const MAX_SHAPE_ISSUES = 5;

export function readProposal(answer: string, scope: PlanScope, locked: readonly WorkStreamPlanTask[]): { tasks: WorkStreamPlanTask[]; issues: WorkStreamPlanIssue[] } {
  const parsed = proposedWorkStreamPlanSchema.safeParse(extractJsonBlock(answer));
  if (!parsed.success) return { tasks: [], issues: parsed.error.issues.slice(0, MAX_SHAPE_ISSUES).map((i) => issue('invalid_plan', null, `${i.path.join('.')}: ${i.message}`.slice(0, 300))) };
  const lockedKeys = new Set(locked.map((t) => t.key));
  const issues: WorkStreamPlanIssue[] = [];
  const proposed = parsed.data.tasks
    .filter((t) => !lockedKeys.has(t.key))
    .flatMap(({ agent, repository, ...content }): WorkStreamPlanTask[] => {
      const agentId = scope.agents.find((a) => a.slug === agent)?.id;
      const onlyRepo = scope.repos.length === 1 ? scope.repos[0] : undefined;
      const repo = repository ? scope.repos.find((r) => r.slug === repository) : onlyRepo;
      if (!agentId) issues.push(issue('unknown_agent', content.key, agent));
      if (repository && !repo) issues.push(issue('unknown_repository', content.key, repository));
      return agentId ? [{ ...content, agentId, repoId: repo?.id ?? null }] : [];
    });
  if (issues.length) return { tasks: [], issues };
  const merged = workStreamPlanTasksSchema.safeParse([...locked, ...proposed]);
  if (!merged.success) return { tasks: [], issues: [issue('invalid_plan', null, merged.error.issues[0]?.message ?? null)] };
  return { tasks: merged.data, issues: planIssues(merged.data, scope) };
}
