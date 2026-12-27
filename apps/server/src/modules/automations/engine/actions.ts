import { isHttpUrl, type Actor, type ChatService, type CreateTaskInput, type Id, type Json, type JsonObject, type Task, type TaskSourceKind, isUuid, uuidOrNull } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { actionProvenance } from '../provenance.ts';
import { assertOwnersWorkflow, startsWithoutPerson } from '../owner-consent.ts';
import { getPath, renderDeep, renderTemplate } from '../template.ts';
import type { AutomationActionDef, AutomationDef, AutomationRunRecord } from '../types.ts';
import { isNoChangesResult, NO_CHANGES_HINT, StepNoChanges, truncate } from './shared.ts';

export type ActionRunner = (automation: AutomationDef, run: AutomationRunRecord, action: AutomationActionDef, vars: JsonObject, unattendedRunner: string | null) => Promise<JsonObject>;

type ActionEnv = { ctx: ModuleContext; signal: AbortSignal };

type ActionHandler<K extends AutomationActionDef['kind']> = (
  env: ActionEnv,
  automation: AutomationDef,
  run: AutomationRunRecord,
  action: Extract<AutomationActionDef, { kind: K }>,
  vars: JsonObject,
  unattendedRunner: string | null,
) => Promise<JsonObject>;

function recurrenceComment(automation: AutomationDef, vars: JsonObject): string {
  const event = getPath(vars, 'trigger.event');
  const url = getPath(vars, 'payload.external.url');
  return [
    `The event happened again (automation "${automation.name}"${typeof event === 'string' && event ? `, ${event}` : ''}); added to this task instead of creating a new one.`,
    typeof url === 'string' && url ? `Source: ${url}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function repoOf(ctx: ModuleContext, orgId: Id, projectId: string | undefined, vars: JsonObject): Promise<Id | null> {
  const repoId = vars['repoId'];
  if (!isUuid(repoId) || !isUuid(projectId)) return null;
  const repo = await ctx.identity.getProjectRepo(repoId).catch(() => null);
  return repo && repo.orgId === orgId && repo.projectId === projectId ? repo.id : null;
}

async function resolveAssignee(ctx: ModuleContext, orgId: Id, assignee: { kind: 'user' | 'agent'; slugOrId: string }, vars: JsonObject): Promise<Actor | null> {
  const ref = renderTemplate(assignee.slugOrId, vars).trim();
  if (!ref) return null;
  if (assignee.kind === 'user') return isUuid(ref) && (await ctx.identity.getOrgRole(ref, orgId)) ? { kind: 'user', id: ref } : null;
  const agents = ctx.services.optional('agents');
  if (!agents) return null;
  const agent = isUuid(ref) ? await agents.getAgent(ref).catch(() => null) : await agents.getAgentBySlug(orgId, ref).catch(() => null);
  return agent && agent.orgId === orgId ? { kind: 'agent', id: agent.id } : null;
}

async function ownerDmChannel(chat: ChatService, automation: AutomationDef, agentId: Id): Promise<Id> {
  const { channelId } = await chat.ensureDirectChannel({
    orgId: automation.orgId,
    members: [
      { kind: 'user', id: automation.ownerId },
      { kind: 'agent', id: agentId },
    ],
    createdBy: automation.ownerId,
  });
  return channelId;
}

const runAgent: ActionHandler<'run_agent'> = async ({ ctx, signal }, automation, run, action, vars, unattendedRunner) => {
  const services = ctx.services;
  const agents = services.agents;
  let agentId = action.agentId;
  if (!agentId && action.agentSlug) {
    const agent = await agents.getAgentBySlug(automation.orgId, action.agentSlug);
    if (!agent) throw new Error(`Agent "${action.agentSlug}" not found; install it from the Marketplace`);
    agentId = agent.id;
  }
  const agent = await agents.getAgent(agentId);
  if (!agent || agent.orgId !== automation.orgId) throw new Error('The agent does not exist in this organization');
  const instruction = renderTemplate(action.instruction, vars);
  const payloadText = truncate(JSON.stringify(vars['payload'] ?? {}, null, 2), 8000);
  const prompt = `${instruction}\n\n<trigger_data>\n${payloadText}\n</trigger_data>` + NO_CHANGES_HINT;
  const projectId = typeof vars['projectId'] === 'string' && vars['projectId'] ? vars['projectId'] : undefined;
  const taskId = typeof getPath(vars, 'task.id') === 'string' ? (getPath(vars, 'task.id') as string) : undefined;
  const provenance = actionProvenance(automation.id, run);
  const runnerTarget = unattendedRunner;
  const repoId = await repoOf(ctx, automation.orgId, projectId, vars);
  const ownerDm = action.replyToOwnerDm ? await ownerDmChannel(services.chat, automation, agentId) : null;
  const contextChannel = ownerDm ?? uuidOrNull(action.postToChannelId);
  const handle = await agents.runAgent(agentId, {
    prompt,
    actingUserId: automation.ownerId,
    ...(runnerTarget ? { runnerTarget } : {}),
    context: {
      automationId: automation.id,
      automationRunId: run.id,
      provenance,
      ...(projectId ? { projectId } : {}),
      ...(repoId ? { repoId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(contextChannel ? { channelId: contextChannel } : {}),
    },
    signal,
  });
  if (action.wait === false) return { agentRunId: handle.runId, agentId, status: 'started' };
  const done = await handle.done;
  if (done.status !== 'succeeded') throw new Error(done.error ?? `The agent ended with the status ${done.status}`);
  const result = done.result ?? '';
  const base: JsonObject = { agentRunId: done.runId, agentId, agentName: agent.name, status: done.status, result: truncate(result) };
  if (isNoChangesResult(result, action.noChangesMarker)) throw new StepNoChanges({ ...base, noChanges: true });
  const replyChannel = ownerDm ?? (action.postToChannelId ? renderTemplate(action.postToChannelId, vars).trim() : '');
  if (isUuid(replyChannel)) {
    const message = await services.chat.postMessage({
      channelId: replyChannel,
      author: { kind: 'agent', id: agentId },
      body: result,
      orgId: automation.orgId,
      onBehalfOf: automation.ownerId,
      metadata: { automationId: automation.id, automationRunId: run.id },
    });
    base['messageId'] = message.id;
  }
  return base;
};

const runWorkflow: ActionHandler<'run_workflow'> = async ({ ctx }, automation, run, action, vars) => {
  const owner: Actor = { kind: 'user', id: automation.ownerId };
  const workflows = ctx.services.workflows;
  let workflowId = action.workflowId;
  if (!workflowId && action.workflowSlug) {
    const wf = await workflows.getDefinitionBySlug(automation.orgId, action.workflowSlug);
    if (!wf) throw new Error(`Workflow "${action.workflowSlug}" not found; install it from the Marketplace`);
    workflowId = wf.id;
  }
  const provenance = actionProvenance(automation.id, run);
  if (startsWithoutPerson(provenance)) await assertOwnersWorkflow(workflows, automation, workflowId);
  const renderedTask = action.taskId ? renderTemplate(action.taskId, vars).trim() : '';
  const taskId = renderedTask || (typeof getPath(vars, 'task.id') === 'string' ? (getPath(vars, 'task.id') as string) : '');
  const projectId = (typeof getPath(vars, 'task.projectId') === 'string' ? (getPath(vars, 'task.projectId') as string) : '') || (typeof vars['projectId'] === 'string' ? vars['projectId'] : '');
  const context: JsonObject = {
    ...(action.context ? (renderDeep(action.context, vars) as JsonObject) : {}),
    trigger: (vars['payload'] ?? {}) as Json,
    automationId: automation.id,
    automationRunId: run.id,
  };
  const wfRun = await workflows.startRun({
    workflowId,
    orgId: automation.orgId,
    projectId: uuidOrNull(projectId),
    taskId: uuidOrNull(taskId),
    context,
    startedBy: owner,
    provenance,
    idempotencyKey: `automation:${run.id}:${action.id ?? 'action'}:${workflowId}`,
  });
  return { workflowRunId: wfRun.id, workflowId, status: wfRun.status };
};

const createTask: ActionHandler<'create_task'> = async ({ ctx }, automation, run, action, vars) => {
  const owner: Actor = { kind: 'user', id: automation.ownerId };
  const services = ctx.services;
  const projectId = renderTemplate(action.projectId || '', vars).trim() || (typeof vars['projectId'] === 'string' ? vars['projectId'] : '');
  if (!isUuid(projectId)) throw new Error('No project for the task; choose a project in the automation or map the integration to a project');
  const project = await ctx.identity.getProject(projectId);
  if (!project || project.orgId !== automation.orgId) throw new Error('The project does not exist in this organization');
  const provenance = actionProvenance(automation.id, run);
  if (action.startWorkflowId && startsWithoutPerson(provenance)) await assertOwnersWorkflow(ctx.services.workflows, automation, action.startWorkflowId);
  const title = truncate(renderTemplate(action.title, vars).trim(), 500) || automation.name;
  const description = action.description ? renderTemplate(action.description, vars) : '';
  const assignee = action.assignee ? await resolveAssignee(ctx, automation.orgId, action.assignee, vars) : null;
  const external = (vars['payload'] as JsonObject | undefined)?.['external'] as { kind?: string; id?: string; url?: string } | undefined;
  const externalUrl = typeof external?.url === 'string' && isHttpUrl(external.url) ? external.url : null;
  const sourceKind = (['sentry', 'github', 'linear'].includes(external?.kind ?? '') ? external!.kind : 'hive') as TaskSourceKind;
  const taskKey = action.dedupeKey ? renderTemplate(action.dedupeKey, vars).trim().slice(0, 500) : '';
  const repoId = await repoOf(ctx, automation.orgId, projectId, vars);
  const input: CreateTaskInput = {
    orgId: automation.orgId,
    projectId,
    ...(repoId ? { repoId } : {}),
    title,
    description,
    ...(action.priority ? { priority: action.priority } : {}),
    ...(assignee ? { assignee } : {}),
    ...(action.labels?.length ? { labels: action.labels.map((l) => renderTemplate(l, vars)).filter(Boolean) } : {}),
    source: { kind: sourceKind, ...(external?.id ? { externalId: String(external.id) } : {}), ...(externalUrl ? { url: externalUrl } : {}) },
    context: { automation: { id: automation.id, name: automation.name, runId: run.id }, trigger: (vars['payload'] ?? {}) as Json },
    ...(externalUrl ? { links: [{ kind: 'url', url: externalUrl, title: external?.kind === 'sentry' ? 'Sentry' : external?.kind === 'github' ? 'GitHub' : 'Source' }] } : {}),
    ...(action.startWorkflowId ? { startWorkflowId: action.startWorkflowId, startWorkflowProvenance: provenance } : {}),
  };
  let task: Task;
  let reused = false;
  if (taskKey) {
    ({ task, reused } = await services.tasks.createTaskDeduped({ ...input, dedupeKey: taskKey }, owner));
  } else {
    task = await services.tasks.createTask(input, owner);
  }
  const summary: JsonObject = { id: task.id, number: task.number, title: task.title, projectId: task.projectId, reused };
  if (reused) {
    await services.tasks
      .addComment(task.id, recurrenceComment(automation, vars), { kind: 'system' }, { automationId: automation.id, automationRunId: run.id })
      .catch((err: unknown) => ctx.log.warn({ err, taskId: task.id }, 'recurrence comment failed'));
    throw new StepNoChanges({ task: summary, reused: true, reason: 'open_task_reused', dedupeKey: taskKey });
  }
  return { task: summary };
};

const postMessage: ActionHandler<'post_message'> = async ({ ctx }, automation, run, action, vars) => {
  const body = renderTemplate(action.body, vars).trim();
  if (!body) throw new StepNoChanges({ reason: 'empty_message' });
  const channelId = renderTemplate(action.channelId, vars).trim();
  if (!isUuid(channelId)) throw new Error('No channel chosen for the message');
  const message = await ctx.services.chat.postMessage({
    channelId,
    author: { kind: 'system' },
    body,
    orgId: automation.orgId,
    onBehalfOf: automation.ownerId,
    metadata: { automationId: automation.id, automationRunId: run.id, automationName: automation.name },
  });
  return { messageId: message.id, channelId };
};

const HANDLERS = {
  run_agent: runAgent,
  run_workflow: runWorkflow,
  create_task: createTask,
  post_message: postMessage,
} satisfies { [K in AutomationActionDef['kind']]: ActionHandler<K> };

export function createActionRunner(ctx: ModuleContext, signal: AbortSignal): ActionRunner {
  const env: ActionEnv = { ctx, signal };
  return async (automation, run, action, vars, unattendedRunner) => {
    const handler = HANDLERS[action.kind] as ActionHandler<typeof action.kind>;
    return handler(env, automation, run, action, vars, unattendedRunner);
  };
}
