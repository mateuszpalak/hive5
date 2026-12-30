import type { Actor, Id, JsonObject, LongFlowRefusal, RunProvenance, StartWorkflowRunInput, Task, TaskConversationReader, WorkflowGraph } from '@hive/contracts';
import { toJsonObject, workflowNeedsTask, isJsonObject } from '@hive/contracts';
import { badRequest, conflict, forbidden, notFound, sm } from '../../../sdk.ts';
import type { BuiltinWorkflow } from '../definition-row.ts';
import { ciTargetOfTask, resolveCiTarget, runProvenance } from '../gates.ts';
import { hasErrors, validateGraph } from '../graph.ts';
import { describeLongFlowNote, resolveRunLongFlow, type WorkflowStartKind } from '../long-flow.ts';
import { callerContext, TRUSTED_CI_KEY } from '../run-context.ts';
import * as store from '../store.ts';
import type { WorkflowRunView } from '../types.ts';
import { advanceLocked } from './advance.ts';
import { clock, type EngineCore } from './core.ts';
import { foldIntoWaitingRun } from './runner-holds.ts';

const LONG_FLOW_REFUSALS: Record<LongFlowRefusal, ReturnType<typeof sm>> = {
  api_token: sm('decideAndReportApiToken'),
  agent: sm('decideAndReportAgent'),
  not_payer_or_admin: sm('decideAndReportPayerOrAdmin'),
};

function isUnattendedStart(input: Pick<StartRunInput, 'startedBy' | 'provenance'>): boolean {
  const kind = input.provenance?.kind;
  if (kind === 'schedule' || kind === 'webhook' || kind === 'event') return true;
  return input.startedBy.kind === 'system';
}

export interface StartRunInput {
  workflowId: Id;
  orgId: Id;
  projectId?: Id | null;
  taskId?: Id | null;
  context?: JsonObject;
  startedBy: Actor;
  idempotencyKey?: string;
  provenance?: RunProvenance;
  longFlow?: StartWorkflowRunInput['longFlow'];
  builtin?: BuiltinWorkflow;
}

interface StartPayer {
  actingUserId: Id | null;
  unattended: boolean;
}

function taskSummary(task: Task, transcript: string | null): JsonObject {
  const context = JSON.parse(JSON.stringify(task.context)) as JsonObject;
  return {
    id: task.id,
    number: task.number,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    labels: task.labels,
    projectId: task.projectId,
    assignee: (task.assignee ?? null) as JsonObject[string],
    source: toJsonObject(task.source),
    context: transcript ? { ...context, conversation: { ...(isJsonObject(context['conversation']) ? context['conversation'] : {}), transcript } } : context,
    ...(task.source.url ? { url: task.source.url } : {}),
    ...(transcript ? { transcript } : {}),
  };
}

async function taskTranscript(core: EngineCore, task: Task, payer: StartPayer): Promise<string | null> {
  if (!task.context.conversation) return null;
  const reader: TaskConversationReader = payer.actingUserId && !payer.unattended ? { kind: 'person', userId: payer.actingUserId } : { kind: 'unattended' };
  const conversation = await core.ctx.services.tasks.readConversation(task.id, reader);
  return conversation?.readable && conversation.transcript.trim() ? conversation.transcript : null;
}

export function startInputs(graph: WorkflowGraph): { key: string; label: string; required: boolean }[] {
  const out: { key: string; label: string; required: boolean }[] = [];
  for (const n of graph.nodes) {
    if (n.kind !== 'start' || !Array.isArray(n.config['inputs'])) continue;
    for (const i of n.config['inputs']) {
      if (!i || typeof i !== 'object' || Array.isArray(i) || typeof i['key'] !== 'string' || !i['key']) continue;
      out.push({ key: i['key'], label: typeof i['label'] === 'string' && i['label'] ? i['label'] : i['key'], required: i['required'] === true });
    }
  }
  return out;
}

async function runContext(
  core: EngineCore,
  input: StartRunInput,
  def: { projectId: Id | null },
  graph: WorkflowGraph,
  payer: StartPayer,
): Promise<{ context: JsonObject; projectId: Id | null; taskId: Id | null }> {
  const context = callerContext(input.context ?? {});
  if (input.projectId && def.projectId && input.projectId !== def.projectId) throw badRequest(sm('workflowAssignedAnotherProject'));
  let projectId = input.projectId ?? def.projectId ?? null;
  const taskId = input.taskId ?? null;
  let linkedTask: Task | null = null;
  if (taskId) {
    const tasks = core.ctx.services.optional('tasks');
    const task = tasks ? await tasks.getTask(taskId).catch(() => null) : null;
    if (tasks && !task) throw badRequest(sm('taskNotFound'));
    if (task) {
      if (task.orgId !== input.orgId) throw forbidden(sm('taskBelongsAnotherOrganization'));
      if (task.projectId && projectId && projectId !== task.projectId) {
        throw badRequest(def.projectId && !input.projectId ? sm('workflowProjectDiffersFromTask') : sm('runProjectMustBeTaskProject'));
      }
      const transcript = await taskTranscript(core, task, payer);
      context['task'] = taskSummary(task, transcript);
      if (transcript) context['transcript'] ??= transcript;
      projectId = projectId ?? task.projectId;
      linkedTask = task;
    }
  }
  if (!taskId && workflowNeedsTask(graph)) throw badRequest(input.provenance?.sourceId?.startsWith('automation:') ? sm('workflowNeedsTaskAutomation') : sm('workflowNeedsTask'));
  const fromWebhook = input.provenance?.kind === 'webhook' ? resolveCiTarget({}, (input.context ?? {}) as JsonObject, { triggerOnly: true }) : null;
  const trustedCi = fromWebhook ?? (linkedTask ? ciTargetOfTask(linkedTask) : null);
  if (trustedCi) context[TRUSTED_CI_KEY] = toJsonObject(trustedCi);
  if (projectId) {
    const project = await core.ctx.identity.getProject(projectId);
    if (!project || project.orgId !== input.orgId) throw badRequest(sm('invalidProject'));
    context['project'] = { id: project.id, name: project.name, slug: project.slug, settings: project.settings as JsonObject };
  }
  const provided = { ...context, ...(isJsonObject(context['inputs']) ? context['inputs'] : {}) };
  const missingInputs = startInputs(graph).filter((i) => i.required && (provided[i.key] === undefined || provided[i.key] === null || provided[i.key] === ''));
  if (missingInputs.length) throw badRequest(sm('missingRequiredInputs', { inputs: missingInputs.map((i) => i.label).join(', ') }));
  return { context, projectId, taskId };
}

export async function startRun(core: EngineCore, input: StartRunInput): Promise<WorkflowRunView> {
  await core.assertModuleOn(input.orgId);
  const key = input.idempotencyKey?.trim().slice(0, 300) || null;
  if (key) {
    const existing = await store.getRunByIdempotencyKey(core.ctx.db, input.orgId, key);
    if (existing) return (await core.view(existing.id))!;
  }
  const def = await store.getDefinition(core.ctx.db, input.workflowId);
  if (!def || def.orgId !== input.orgId || def.builtin !== input.builtin) throw notFound(sm('workflowNotFound'));
  if (def.archivedAt) throw conflict(sm('workflowArchived'));
  const graph = await core.graphFor(def.id, def.version);
  const issues = validateGraph(graph);
  if (hasErrors(issues)) {
    throw badRequest(
      sm('workflowHasErrors', {
        errors: issues
          .filter((i) => i.level === 'error')
          .map((i) => i.message)
          .join('; '),
      }),
    );
  }
  const actingUserId = await resolveActingUser(core, input, def.createdBy, callerContext(input.context ?? {}));
  const derived = runProvenance(input, actingUserId);
  const { context, projectId, taskId } = await runContext(core, input, def, graph, { actingUserId, unattended: isUnattendedStart(input) || !derived.onBehalfOfOwner });
  const provenance = isUnattendedStart(input) && input.startedBy.kind === 'user' && input.startedBy.id !== actingUserId ? { ...derived, onBehalfOfOwner: false } : derived;
  const startKind: WorkflowStartKind = input.startedBy.kind === 'agent' || input.provenance?.kind === 'agent' ? 'agent' : isUnattendedStart(input) ? 'unattended' : 'manual';
  const starterId = input.startedBy.kind === 'user' ? input.startedBy.id : null;
  const mode = resolveRunLongFlow({
    workflowDefault: def.longFlow ?? null,
    start: startKind,
    authorId: def.createdBy,
    payerId: actingUserId,
    starterId,
    starterRole: starterId && startKind === 'manual' ? await core.ctx.identity.getOrgRole(starterId, input.orgId) : null,
    via: input.longFlow?.via ?? null,
    requested: input.longFlow?.settings ?? null,
  });
  if (!mode.ok) throw forbidden(LONG_FLOW_REFUSALS[mode.reason]);
  const modeLog = mode.note ? `[${clock()}] ${describeLongFlowNote(mode.note)}\n` : mode.longFlow ? `[${clock()}] "Decide and report": the agents decide their own questions and report them\n` : '';
  if (provenance.kind === 'schedule') {
    const folded = await foldIntoWaitingRun(core, def.id, provenance.sourceId ?? null);
    if (folded) return folded;
  }

  const run = await core.ctx.db.begin(async (tx) => {
    const row = await store.insertRun(tx, {
      workflowId: def.id,
      workflowVersion: def.version,
      orgId: input.orgId,
      projectId,
      taskId,
      context,
      startedBy: input.startedBy,
      actingUserId,
      idempotencyKey: key,
      provenance,
      longFlow: mode.longFlow,
    });
    if (!row) return null;
    await store.insertSteps(
      tx,
      row.id,
      graph.nodes.map((n) => ({ nodeId: n.id, nodeKind: n.kind, attempt: 1, ...(n.kind === 'start' && modeLog ? { log: modeLog } : {}) })),
    );
    return row;
  });
  if (!run) {
    const existing = key ? await store.getRunByIdempotencyKey(core.ctx.db, input.orgId, key) : null;
    if (!existing) throw conflict(sm('couldNotStartRun'));
    return (await core.view(existing.id))!;
  }
  await core.ctx.audit({
    orgId: input.orgId,
    actor: input.startedBy,
    action: 'workflow.run.started',
    target: run.id,
    data: {
      workflowId: def.id,
      version: def.version,
      provenance: toJsonObject(provenance),
      decisionMode: mode.longFlow ? 'decide_and_report' : 'ask',
      ...(mode.longFlow ? { longFlowSource: mode.longFlow.source } : {}),
    },
  });
  if (taskId) void core.track(linkRunToTask(core, taskId, run.id));
  await core.emit(run, { steps: [], run: true }, def.name);
  await core.track(core.locks.run(run.id, () => advanceLocked(core, run.id)));
  return (await core.view(run.id, def.name))!;
}

async function resolveActingUser(core: EngineCore, input: StartRunInput, createdBy: Id | null, context: JsonObject): Promise<Id | null> {
  if (input.startedBy.kind === 'user' && !isUnattendedStart(input)) return input.startedBy.id;
  const members = await core.ctx.identity.listMembers(input.orgId);
  const ids = new Set(members.map((m) => m.userId));
  const fromCtx = typeof context['actingUserId'] === 'string' ? context['actingUserId'] : null;
  if (input.startedBy.kind === 'agent' && fromCtx && ids.has(fromCtx)) return fromCtx;
  return createdBy && ids.has(createdBy) ? createdBy : null;
}

export async function linkRunToTask(core: EngineCore, taskId: Id, runId: Id): Promise<void> {
  const tasks = core.ctx.services.optional('tasks');
  if (!tasks) return;
  try {
    const task = await tasks.getTask(taskId);
    if (!task || task.links.some((l) => l.kind === 'workflow_run' && l.runId === runId)) return;
    await tasks.updateTask(taskId, { links: [...task.links, { kind: 'workflow_run', runId }] }, { kind: 'system' });
  } catch (err) {
    core.ctx.log.warn({ err, taskId, runId }, 'linking run to task failed');
  }
}
