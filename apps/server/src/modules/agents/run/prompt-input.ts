import { agentReplyStyleOf, type AgentRunContext, type Id, type MemoryItem, type ProjectRepo, type RunAgentOptions } from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';
import { getRunLongFlow } from '../decide-and-report.ts';
import { isPendingSuggestion, replyStylePerson } from '../learning.ts';
import { listOpenQuestions, MAX_OPEN_QUESTIONS, openQuestionsText } from '../open-questions.ts';
import { capabilitiesFor } from '../policy.ts';
import { replyLanguageOf, type PromptInput } from '../prompt.ts';
import type { RunManagerDeps } from '../runner.ts';
import type { AgentDetails } from '../types.ts';
import type { WorkspaceInfo } from '../workspace.ts';

export function transcriptInPrompt(prompt: string, context: AgentRunContext): AgentRunContext {
  const t = context.transcript?.trim();
  if (!t) return context;
  const probe = t.slice(0, 200);
  if (!prompt.includes(probe)) return context;
  const { transcript: _t, ...rest } = context;
  return rest;
}

export async function promptInput(
  d: Pick<RunManagerDeps, 'ctx'>,
  agent: AgentDetails,
  options: RunAgentOptions & { context: AgentRunContext },
  workspace: WorkspaceInfo,
  skills: { name: string; description: string }[],
  tools: ToolDefinition[],
  runId: Id,
): Promise<PromptInput> {
  const { ctx } = d;
  const knowledge = ctx.services.optional('knowledge');
  const projectId = options.context.projectId ?? (agent.knowledgeScope.kind === 'project' ? agent.knowledgeScope.projectId : null);
  const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      ctx.log.warn({ err }, 'prompt context unavailable');
      return fallback;
    }
  };
  const caps = capabilitiesFor(options.context.provenance, options.actingUserId);
  const stylePerson = replyStylePerson(options.context.provenance, options.actingUserId);
  const [user, orgs, project, task, guidelines, userMemories, agentMemories, personSettings, longFlow] = await Promise.all([
    ctx.identity.getUser(options.actingUserId),
    safe(() => ctx.identity.listOrgs(options.actingUserId), []),
    projectId ? safe(() => ctx.identity.getProject(projectId), null) : Promise.resolve(null),
    options.context.taskId ? safe(async () => (await ctx.services.optional('agentTasks')?.getTask(options.context.taskId!)) ?? null, null) : Promise.resolve(null),
    knowledge ? safe(async () => (await knowledge.guidelinesFor(projectId, agent.orgId)).text, '') : Promise.resolve(''),
    knowledge && caps.personalMemory
      ? safe(() => knowledge.recall({ orgId: agent.orgId, owner: { kind: 'user', id: options.actingUserId }, limit: 20 }), [] as MemoryItem[])
      : Promise.resolve([] as MemoryItem[]),
    knowledge && caps.agentMemory
      ? safe(async () => {
          const items = await knowledge.recall({
            orgId: agent.orgId,
            owner: { kind: 'agent', id: agent.id },
            limit: 30,
            ...(caps.agentPrivateMemory ? {} : { sharedOnly: true }),
            ...(projectId ? { projectId } : {}),
          });
          return items.filter((m) => !isPendingSuggestion(m)).slice(0, 20);
        }, [] as MemoryItem[])
      : Promise.resolve([] as MemoryItem[]),
    stylePerson ? safe(() => ctx.identity.getSettings(stylePerson), null) : Promise.resolve(null),
    safe(() => getRunLongFlow(ctx.db, runId), null),
  ]);
  const openQuestions = stylePerson
    ? await safe(
        () =>
          listOpenQuestions(ctx, {
            orgId: agent.orgId,
            personId: stylePerson,
            viewerId: options.actingUserId,
            runChannelId: typeof options.context.channelId === 'string' ? options.context.channelId : null,
            limit: MAX_OPEN_QUESTIONS,
          }),
        [],
      )
    : [];
  const repos = project && project.orgId === agent.orgId ? await safe(() => ctx.identity.listProjectRepos(project.id), [] as ProjectRepo[]) : [];
  const person = openQuestions.length ? (stylePerson === options.actingUserId ? user : await safe(() => ctx.identity.getUser(stylePerson!), null)) : null;
  return {
    agent,
    user: user ? { name: user.name || user.email, email: user.email } : null,
    org: orgs.find((o) => o.id === agent.orgId) ?? null,
    project: project && project.orgId === agent.orgId ? { name: project.name, description: project.description, githubRepo: project.settings.githubRepo ?? null } : null,
    repos,
    task: task && task.orgId === agent.orgId ? { number: task.number, title: task.title, description: task.description, status: task.status } : null,
    guidelines,
    userMemories,
    agentMemories,
    context: transcriptInPrompt(options.prompt, options.context),
    skills,
    tools: tools.map((t) => ({ name: t.name, description: t.description })),
    workspace,
    replyStyle: agentReplyStyleOf(personSettings),
    replyLanguage: replyLanguageOf(personSettings),
    decisionMode: longFlow ? 'decide_and_report' : 'ask',
    openQuestions: openQuestions.length ? { personName: person?.name || 'this person', text: openQuestionsText(openQuestions, { selfAgentId: agent.id }) } : null,
  };
}
