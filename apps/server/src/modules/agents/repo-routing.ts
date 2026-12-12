import {
  DEFAULT_AGENT_DECISION_TIMEOUT_SECONDS,
  MAX_CHOICE_OPTIONS,
  repoMapLine,
  resolveRepoRoute,
  type AgentRunContext,
  type Decision,
  type Id,
  type Project,
  type ProjectRepo,
  type RepoRoute,
  type RunnerJobRepo,
  type Task,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';

export type RunRepoSource = 'task' | 'run' | 'project';

export interface RunRepoPlan {
  project: Project;
  task: Task | null;
  repos: ProjectRepo[];
  route: RepoRoute;
  source: RunRepoSource;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

async function fromDirectConversation(ctx: ModuleContext, context: AgentRunContext): Promise<boolean> {
  if (typeof context.channelId !== 'string') return false;
  const channel = await ctx.services
    .optional('chat')
    ?.getChannel(context.channelId)
    .catch(() => null);
  return !channel || channel.kind === 'dm' || channel.kind === 'group_dm';
}

async function projectOnlyId(ctx: ModuleContext, context: AgentRunContext): Promise<Id | null> {
  if (!isUuid(context.projectId)) return null;
  return (await fromDirectConversation(ctx, context)) ? null : context.projectId;
}

export async function planRunRepo(ctx: ModuleContext, orgId: Id, context: AgentRunContext): Promise<RunRepoPlan | null> {
  if (context.workspace === 'none') return null;
  const tasks = ctx.services.optional('agentTasks');
  const task = context.taskId ? await tasks?.getTask(context.taskId).catch(() => null) : null;
  if (task && task.orgId !== orgId) return null;
  const runRepoId = isUuid(context.repoId) ? context.repoId : null;
  const source: RunRepoSource = task ? 'task' : runRepoId ? 'run' : 'project';
  const projectId = source === 'task' ? task?.projectId : source === 'run' && runRepoId ? (await ctx.identity.getProjectRepo(runRepoId))?.projectId : await projectOnlyId(ctx, context);
  if (!projectId) return null;
  const project = await ctx.identity.getProject(projectId);
  if (!project || project.orgId !== orgId) return null;
  const repos = await ctx.identity.listProjectRepos(project.id);
  let boardDefaultRepoIds: Id[] = [];
  if (task && tasks) {
    const boards = await Promise.resolve()
      .then(() => tasks.listBoards(project.id))
      .catch(() => []);
    boardDefaultRepoIds = boards.find((b) => b.id === task.boardId)?.defaultRepoIds ?? [];
  }
  return { project, task: task ?? null, repos, source, route: resolveRepoRoute({ repos, runRepoId, taskRepoId: task?.repoId ?? null, boardDefaultRepoIds }) };
}

export function repoChoiceOptions(candidates: readonly ProjectRepo[]): { options: { label: string; description?: string }[]; allowFreeText: boolean } {
  const shown = candidates.slice(0, MAX_CHOICE_OPTIONS);
  return {
    options: shown.map((r) => {
      const description = [r.role, r.description.trim().replace(/\s+/g, ' ')].filter(Boolean).join(': ').slice(0, 300);
      return { label: `${r.name} (${r.slug})`.slice(0, 120), ...(description ? { description } : {}) };
    }),
    allowFreeText: candidates.length > shown.length,
  };
}

export function repoFromAnswer(candidates: readonly ProjectRepo[], decision: Pick<Decision, 'status' | 'answer'>): ProjectRepo | null {
  if (decision.status !== 'answered' || !decision.answer) return null;
  const { key, text } = decision.answer;
  if (key) {
    const index = 'ABCDEF'.indexOf(key);
    const picked = index >= 0 && index < MAX_CHOICE_OPTIONS ? candidates[index] : undefined;
    if (picked) return picked;
  }
  const typed = text?.trim().toLowerCase().replace(/^`|`$/g, '');
  if (!typed) return null;
  return candidates.find((r) => r.slug === typed) ?? candidates.find((r) => r.name.toLowerCase() === typed) ?? null;
}

export interface AskRepoInput {
  agent: { id: Id; orgId: Id; name: string };
  actingUserId: Id;
  runId: Id;
  context: AgentRunContext;
  plan: RunRepoPlan & { route: { kind: 'ambiguous' } };
  taskKey?: string | null;
  signal?: AbortSignal;
  onAsked?: (decision: Decision) => Promise<void> | void;
}

export type AskRepoOutcome = { kind: 'chosen'; repo: ProjectRepo; by: string } | { kind: 'unanswered'; reason: string };

export async function askForRepo(ctx: ModuleContext, input: AskRepoInput): Promise<AskRepoOutcome> {
  const decisions = ctx.services.optional('chat')?.decisions;
  if (!decisions) return { kind: 'unanswered', reason: 'cannot ask about the repository (no chat module)' };
  const { candidates } = input.plan.route;
  const { options, allowFreeText } = repoChoiceOptions(candidates);
  const what = input.plan.task ? `task ${input.taskKey ?? `#${input.plan.task.number}`} "${input.plan.task.title.slice(0, 120)}"` : `the run in project ${input.plan.project.name}`;
  const context = [
    `Project **${input.plan.project.name}** has several repositories, and ${input.plan.task ? 'neither the task nor its board points to' : 'the run does not point to'} one. The agent does not guess: it creates the worktree only in the chosen repository${input.plan.task ? ' and saves it in the task' : ''}.`,
    '',
    ...candidates.map((r) => `- ${repoMapLine(r)}`),
    ...(allowFreeText ? ['', 'A repository not on the list: type its identifier.'] : []),
  ]
    .join('\n')
    .slice(0, 4000);
  const conversationId = input.context['conversationId'];
  const channelId = typeof input.context.channelId === 'string' ? input.context.channelId : null;
  const seconds = DEFAULT_AGENT_DECISION_TIMEOUT_SECONDS;
  let requested: Decision;
  try {
    requested = await decisions.request({
      orgId: input.agent.orgId,
      asker: { kind: 'agent', id: input.agent.id, onBehalfOf: input.actingUserId, runId: input.runId },
      channelId,
      ...(channelId && typeof input.context.threadId === 'string' ? { threadId: input.context.threadId } : {}),
      ...(channelId && typeof conversationId === 'string' ? { conversationId } : {}),
      addressee: null,
      question: `In which repository should I work on ${what}?`.slice(0, 500),
      options,
      allowFreeText,
      context,
      expiresAt: new Date(Date.now() + seconds * 1000),
      key: `repo-choice:${input.runId}`,
    });
  } catch (err) {
    return { kind: 'unanswered', reason: `could not ask about the repository (${err instanceof Error ? err.message : String(err)})` };
  }
  await input.onAsked?.(requested);
  const final = await decisions.wait(requested.id, { timeoutMs: seconds * 1000 + 1000, ...(input.signal ? { signal: input.signal } : {}) });
  if (final.status === 'pending') {
    await decisions.cancel(final.id).catch(() => undefined);
    return { kind: 'unanswered', reason: 'the run was stopped before the repository was chosen' };
  }
  const repo = repoFromAnswer(candidates, final);
  if (repo) return { kind: 'chosen', repo, by: final.answer?.answeredBy.name ?? 'someone' };
  if (final.status === 'answered') return { kind: 'unanswered', reason: 'the answer does not point to any of the project repositories' };
  return { kind: 'unanswered', reason: final.status === 'expired' ? 'nobody chose a repository within 30 minutes' : 'the repository question was cancelled' };
}

export function runnerJobRepo(repo: ProjectRepo): RunnerJobRepo {
  return { id: repo.id, projectId: repo.projectId, slug: repo.slug, name: repo.name, githubRepo: repo.githubRepo, defaultBranch: repo.defaultBranch, primary: repo.primary };
}

export function deviceCannotRunRepo(job: { repo?: RunnerJobRepo | null }, supportsRepoPaths: boolean): boolean {
  return Boolean(job.repo && !job.repo.primary && !supportsRepoPaths);
}
