import type { Actor, AgentRunEvent, Id, JsonObject, KnowledgeDocType, MarketplaceService, WorkflowNode } from '@hive/contracts';
import type { AppContext } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { createPluginKv } from '../../sdk.ts';
import { evaluate, toStr, truthy } from './expression.ts';
import { classifyEdge, type GraphIndex } from './graph.ts';
import { renderDeep } from './template.ts';
import type { RunRow, StepOutcome, StepRow, WorkflowArtifact } from './types.ts';
import * as store from './store.ts';

/** Everything an executor gets for one step attempt. */
export interface ExecContext {
  ctx: ModuleContext;
  run: RunRow;
  workflowName: string;
  idx: GraphIndex;
  node: WorkflowNode;
  step: StepRow;
  /** node config with {{variables}} rendered */
  input: JsonObject;
  /** run scope (context, steps, artifacts, task …) */
  scope: Record<string, unknown>;
  signal: AbortSignal;
  log(line: string): void;
  setMeta(meta: JsonObject): Promise<void>;
  /** register a cancel hook (called when the run is cancelled / step interrupted) */
  onCancel(fn: () => void | Promise<void>): void;
  saveArtifact(input: { name: string; title: string; body: string; docType?: KnowledgeDocType }): Promise<WorkflowArtifact>;
}

export type Executor = (ec: ExecContext) => Promise<StepOutcome>;

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown, def: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && !Number.isNaN(Number(v)) ? Number(v) : def);

function toJson(v: unknown): JsonObject[string] {
  if (v === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(v)) as JsonObject[string];
  } catch {
    return String(v);
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}

const DOC_TYPES = new Set<KnowledgeDocType>(['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact']);

export interface ArtifactSpec {
  name: string;
  title: string;
  docType: KnowledgeDocType;
}

/** `artifact: "name" | true | { name | key, title?, type? }` (catalog workflows use `key` + knowledge `type`). */
export function artifactSpec(input: JsonObject, node: WorkflowNode): ArtifactSpec | null {
  const a = input['artifact'];
  if (!a) return null;
  if (typeof a === 'string') return a.trim() ? { name: a.trim(), title: node.label || a.trim(), docType: 'artifact' } : null;
  if (a === true) return { name: node.id, title: node.label || node.id, docType: 'artifact' };
  if (typeof a === 'object' && !Array.isArray(a)) {
    const name = s(a['name']) || s(a['key']);
    if (!name) return null;
    const type = s(a['type']) as KnowledgeDocType;
    return { name, title: s(a['title']) || node.label || name, docType: DOC_TYPES.has(type) ? type : 'artifact' };
  }
  return null;
}

/**
 * Agents end their answer with a ```json block (skill convention) — its fields become step output
 * fields (`nodes.review.output.verdict`). Returns null when there is no parseable trailing object.
 */
export function extractJsonBlock(text: string): JsonObject | null {
  const blocks = [...text.matchAll(/```(?:json|JSON)?\s*\n([\s\S]*?)```/g)];
  for (let i = blocks.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(blocks[i]![1]!.trim()) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as JsonObject;
    } catch {
      // not JSON — try the previous block
    }
  }
  const trimmed = text.trim();
  const brace = trimmed.lastIndexOf('\n{');
  if (trimmed.endsWith('}') && brace >= 0) {
    try {
      const v = JSON.parse(trimmed.slice(brace + 1)) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as JsonObject;
    } catch {
      return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// start / end / condition
// ---------------------------------------------------------------------------------------------

export const startExecutor: Executor = async (ec) => ({ status: 'succeeded', output: { context: ec.run.context } });

export const endExecutor: Executor = async (ec) => {
  const outcome = ec.input['outcome'] === 'failed' || ec.input['outcome'] === 'cancelled' ? ec.input['outcome'] : 'succeeded';
  const message = s(ec.input['message']);
  return { status: 'succeeded', output: { outcome, ...(message ? { message } : {}) } };
};

export const conditionExecutor: Executor = async (ec) => {
  // evaluated against the raw config (not the rendered one) so `{{x}}` inside the expression is parsed as a path
  const expr = s(ec.node.config['expression']);
  if (!expr) return { status: 'failed', error: 'Brak wyrażenia warunku' };
  try {
    const value = evaluate(expr, ec.scope);
    const result = truthy(value);
    ec.log(`Warunek „${expr}” → ${result ? 'prawda' : 'fałsz'}`);
    return { status: 'succeeded', output: { result, value: toJson(value) } };
  } catch (err) {
    return { status: 'failed', error: `Błąd w wyrażeniu: ${errMsg(err)}` };
  }
};

// ---------------------------------------------------------------------------------------------
// agent
// ---------------------------------------------------------------------------------------------

function describeEvent(ev: AgentRunEvent): string | null {
  switch (ev.type) {
    case 'message':
      return ev.text.trim() ? ev.text.trim() : null;
    case 'tool_use':
      return `→ narzędzie: ${ev.name}`;
    case 'tool_result':
      return ev.isError ? `✗ błąd narzędzia (${ev.id})` : null;
    case 'error':
      return `Błąd: ${ev.message}`;
    case 'approval_request':
      return `Agent prosi o zgodę: ${ev.title}`;
    case 'status':
      return ev.status === 'blocked' ? 'Agent czeka na decyzję człowieka' : null;
    default:
      return null;
  }
}

/** Latest rejection comment in the run (fed back to agents re-running after a rejected gate). */
function lastRejection(scope: Record<string, unknown>): string | null {
  const r = scope['lastRejection'];
  if (r && typeof r === 'object' && typeof (r as Record<string, unknown>)['comment'] === 'string') return (r as Record<string, string>)['comment'] || null;
  return null;
}

export function buildAgentPrompt(ec: Pick<ExecContext, 'input' | 'scope' | 'step' | 'workflowName' | 'node'>): string {
  const instruction = s(ec.input['instruction']) || `Wykonaj krok „${ec.node.label || ec.node.id}” workflow „${ec.workflowName}”.`;
  const parts = [instruction];
  const task = ec.scope['task'] as Record<string, unknown> | undefined;
  const ctxLines: string[] = [`Workflow: ${ec.workflowName}`, `Krok: ${ec.node.label || ec.node.id}`];
  if (task && typeof task === 'object' && task['title']) {
    ctxLines.push(`Zadanie: ${toStr(task['title'])}${task['number'] ? ` (#${toStr(task['number'])})` : ''}`);
    if (s(task['description'])) ctxLines.push(`Opis zadania:\n${s(task['description'])}`);
  }
  if (ec.step.attempt > 1) {
    const rej = lastRejection(ec.scope);
    if (rej) ctxLines.push(`Poprzednia wersja została odrzucona z komentarzem:\n${rej}\nUwzględnij te uwagi.`);
  }
  if (ec.input['includeContext'] !== false) parts.push(`---\nKontekst przebiegu:\n${ctxLines.join('\n')}`);
  return parts.join('\n\n');
}

export const agentExecutor: Executor = async (ec) => {
  const agents = ec.ctx.services.optional('agents');
  if (!agents) return { status: 'failed', error: 'Moduł agentów jest niedostępny' };
  const agentId = s(ec.input['agentId']);
  const agentSlug = s(ec.input['agentSlug']);
  const agent = agentId ? await agents.getAgent(agentId) : agentSlug ? await agents.getAgentBySlug(ec.run.orgId, agentSlug) : null;
  if (!agent || agent.orgId !== ec.run.orgId) return { status: 'failed', error: `Nie znaleziono agenta ${agentSlug || agentId || '(nie wybrano)'}` };
  const actingUserId = ec.run.actingUserId;
  if (!actingUserId) return { status: 'failed', error: 'Brak użytkownika, w imieniu którego ma działać agent' };

  const prompt = buildAgentPrompt(ec);
  const retries = Math.min(Math.max(num(ec.input['retries'], 0), 0), 5);
  const timeoutMin = num(ec.input['timeoutMinutes'], 0);
  let lastError = 'Agent nie zakończył pracy';
  for (let attempt = 0; attempt <= retries && !ec.signal.aborted; attempt++) {
    if (attempt > 0) {
      ec.log(`Ponawiam uruchomienie agenta (${attempt + 1}/${retries + 1})`);
      await sleep(Math.min(2000 * attempt, 10_000), ec.signal);
    }
    ec.log(`Uruchamiam agenta ${agent.name}`);
    const handle = await agents.runAgent(agent.id, {
      prompt,
      actingUserId,
      context: {
        ...(ec.run.projectId ? { projectId: ec.run.projectId } : {}),
        ...(ec.run.taskId ? { taskId: ec.run.taskId } : {}),
        workflowRunId: ec.run.id,
        workflowNodeId: ec.node.id,
        ...(s(ec.input['workspace']) === 'none' || s(ec.input['workspace']) === 'task_worktree' ? { workspace: s(ec.input['workspace']) as 'none' | 'task_worktree' } : {}),
      },
      ...(s(ec.input['model']) ? { model: s(ec.input['model']) } : {}),
      signal: ec.signal,
    });
    const off = handle.onEvent((ev) => {
      const line = describeEvent(ev);
      if (line) ec.log(line);
    });
    ec.onCancel(() => handle.cancel('Przebieg workflow anulowany'));
    await ec.setMeta({ agentRunId: handle.runId, agentId: agent.id });
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (timeoutMin > 0) timer = setTimeout(() => void handle.cancel('Przekroczono limit czasu'), timeoutMin * 60_000);
    const res = await handle.done;
    off();
    if (timer) clearTimeout(timer);
    if (res.status === 'succeeded') {
      const result = res.result ?? '';
      const fields = extractJsonBlock(result) ?? {};
      const output: JsonObject = { ...fields, result, agentRunId: res.runId, agentId: agent.id, agentName: agent.name };
      const spec = artifactSpec(ec.input, ec.node);
      if (spec && result.trim()) {
        const art = await ec.saveArtifact({ name: spec.name, title: spec.title, body: result, docType: spec.docType });
        output['artifact'] = { id: art.id, name: art.name, docId: art.docId };
      }
      return { status: 'succeeded', output };
    }
    lastError = res.error ?? `Agent zakończył pracę ze statusem ${res.status}`;
    if (res.status === 'cancelled') break;
  }
  return { status: 'failed', error: lastError };
};

// ---------------------------------------------------------------------------------------------
// action (app plugins + built-in hive.* actions)
// ---------------------------------------------------------------------------------------------

/** Runs an action of an installed app (marketplace decrypts the settings and loads the plugin). */
async function runAppAction(ec: ExecContext, action: string, params: JsonObject): Promise<JsonObject> {
  const marketplace = ec.ctx.services.optional('marketplace');
  if (!marketplace) throw new Error('Marketplace jest niedostępny — nie można uruchomić akcji aplikacji');
  return marketplace.runAppAction({ orgId: ec.run.orgId, action, input: params });
}

function taskAssignee(scope: Record<string, unknown> | undefined): Actor | null {
  const task = scope?.['task'];
  const a = task && typeof task === 'object' ? (task as Record<string, unknown>)['assignee'] : null;
  if (a && typeof a === 'object' && ((a as Actor).kind === 'user' || (a as Actor).kind === 'agent') && typeof (a as { id?: unknown }).id === 'string') return a as Actor;
  return null;
}

function asActor(v: unknown, run: RunRow, scope?: Record<string, unknown>, admins?: Id[]): Actor | null {
  if (v === 'starter' || v === 'workflow_starter') {
    if (run.startedByKind === 'user' && run.startedById) return { kind: 'user', id: run.startedById };
    return run.actingUserId ? { kind: 'user', id: run.actingUserId } : null;
  }
  if (v === 'task_assignee') return taskAssignee(scope) ?? asActor('starter', run);
  if ((v === 'project_admins' || v === 'org_admins') && admins?.[0]) return { kind: 'user', id: admins[0] };
  if (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)) return { kind: 'user', id: v };
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if ((o['kind'] === 'user' || o['kind'] === 'agent') && typeof o['id'] === 'string' && o['id']) return { kind: o['kind'], id: o['id'] };
  }
  return null;
}

/** Built-in actions that need no app plugin. */
export const BUILTIN_ACTIONS: Record<string, { description: string; params: string[]; run(ec: ExecContext, p: JsonObject): Promise<StepOutcome> }> = {
  'hive.post_message': {
    description: 'Wyślij wiadomość na kanał czatu',
    params: ['channelId', 'body'],
    async run(ec, p) {
      const chat = ec.ctx.services.optional('chat');
      if (!chat) return { status: 'failed', error: 'Moduł czatu jest niedostępny' };
      if (!s(p['channelId']) || !s(p['body'])) return { status: 'failed', error: 'Wymagane parametry: channelId, body' };
      const msg = await chat.postMessage({
        channelId: s(p['channelId']),
        author: { kind: 'system' },
        body: s(p['body']),
        orgId: ec.run.orgId,
        ...(ec.run.actingUserId ? { onBehalfOf: ec.run.actingUserId } : {}),
        metadata: { workflowRunId: ec.run.id, workflowNodeId: ec.node.id },
      });
      return { status: 'succeeded', output: { messageId: msg.id, channelId: msg.channelId } };
    },
  },
  'hive.create_task': {
    description: 'Utwórz zadanie w projekcie',
    params: ['title', 'description', 'projectId', 'assignee', 'priority'],
    async run(ec, p) {
      const tasks = ec.ctx.services.optional('tasks');
      if (!tasks) return { status: 'failed', error: 'Moduł zadań jest niedostępny' };
      const projectId = s(p['projectId']) || ec.run.projectId;
      if (!projectId) return { status: 'failed', error: 'Brak projektu dla nowego zadania' };
      if (!s(p['title'])) return { status: 'failed', error: 'Wymagany parametr: title' };
      const task = await tasks.createTask(
        {
          orgId: ec.run.orgId,
          projectId,
          title: s(p['title']),
          description: s(p['description']),
          assignee: asActor(p['assignee'], ec.run),
          ...(['none', 'low', 'medium', 'high', 'urgent'].includes(s(p['priority'])) ? { priority: s(p['priority']) as 'low' } : {}),
          links: [{ kind: 'workflow_run', runId: ec.run.id }],
        },
        { kind: 'system' },
      );
      return { status: 'succeeded', output: { taskId: task.id, taskNumber: task.number } };
    },
  },
  'hive.update_task': {
    description: 'Zmień zadanie powiązane z przebiegiem (status, priorytet, etykiety)',
    params: ['taskId', 'status', 'priority', 'labels', 'title', 'description'],
    async run(ec, p) {
      const tasks = ec.ctx.services.optional('tasks');
      if (!tasks) return { status: 'failed', error: 'Moduł zadań jest niedostępny' };
      const taskId = s(p['taskId']) || ec.run.taskId;
      if (!taskId) return { status: 'failed', error: 'Przebieg nie jest powiązany z zadaniem' };
      const patch: Record<string, unknown> = {};
      for (const k of ['status', 'priority', 'title', 'description'] as const) if (s(p[k])) patch[k] = s(p[k]);
      if (Array.isArray(p['labels'])) patch['labels'] = p['labels'].map(toStr);
      const task = await tasks.updateTask(taskId, patch, { kind: 'system' });
      return { status: 'succeeded', output: { taskId: task.id, status: task.status } };
    },
  },
  'hive.set': {
    description: 'Ustaw zmienne kontekstu przebiegu',
    params: ['values'],
    async run(_ec, p) {
      const values = p['values'];
      if (!values || typeof values !== 'object' || Array.isArray(values)) return { status: 'failed', error: 'Parametr values musi być obiektem' };
      return { status: 'succeeded', output: { values }, contextPatch: values as JsonObject };
    },
  },
  'hive.save_artifact': {
    description: 'Zapisz artefakt (dokument w wiedzy) powiązany z przebiegiem',
    params: ['name', 'title', 'body'],
    async run(ec, p) {
      const name = s(p['name']);
      if (!name || !s(p['body'])) return { status: 'failed', error: 'Wymagane parametry: name, body' };
      const art = await ec.saveArtifact({ name, title: s(p['title']) || name, body: toStr(p['body']) });
      return { status: 'succeeded', output: { artifactId: art.id, docId: art.docId, name } };
    },
  },
  'hive.notify': {
    description: 'Wyślij powiadomienie do użytkowników',
    params: ['userIds', 'title', 'body'],
    async run(ec, p) {
      const ids = (Array.isArray(p['userIds']) ? p['userIds'] : [p['userIds']]).map(toStr).filter(Boolean);
      if (p['userIds'] === 'starter' && ec.run.startedById) ids.splice(0, ids.length, ec.run.startedById);
      if (ids.length === 0) return { status: 'failed', error: 'Brak odbiorców powiadomienia' };
      await ec.ctx.bus.emit(
        'notification',
        {
          notification: {
            id: crypto.randomUUID(),
            kind: 'workflow',
            title: s(p['title']) || ec.workflowName,
            body: s(p['body']),
            link: `/workflows/runs/${ec.run.id}`,
            createdAt: new Date().toISOString(),
          },
        },
        { audience: { users: ids } },
      );
      return { status: 'succeeded', output: { notified: ids } };
    },
  },
};

export const actionExecutor: Executor = async (ec) => {
  const action = s(ec.input['action']);
  if (!action) return { status: 'failed', error: 'Nie wybrano akcji' };
  const params = (ec.input['params'] && typeof ec.input['params'] === 'object' && !Array.isArray(ec.input['params']) ? ec.input['params'] : {}) as JsonObject;
  const builtin = BUILTIN_ACTIONS[action];
  const retries = Math.min(Math.max(num(ec.input['retries'], 0), 0), 5);
  let lastError = '';
  for (let attempt = 0; attempt <= retries && !ec.signal.aborted; attempt++) {
    if (attempt > 0) {
      ec.log(`Ponawiam akcję (${attempt + 1}/${retries + 1})`);
      await sleep(Math.min(2000 * attempt, 10_000), ec.signal);
    }
    try {
      ec.log(`Akcja ${action}`);
      // durable marker: after a crash past this point the side effect may already have happened,
      // so recovery must not blindly run the action again (see engine.recover)
      await ec.setMeta({ actionStartedAt: new Date().toISOString(), actionAttempt: attempt + 1 });
      if (builtin) {
        const out = await builtin.run(ec, params);
        if (out.status !== 'failed') return out;
        lastError = out.error;
        continue;
      }
      const output = await runAppAction(ec, action, params);
      const spec = artifactSpec(ec.input, ec.node);
      if (spec) {
        const art = await ec.saveArtifact({ name: spec.name, title: spec.title, docType: spec.docType, body: '```json\n' + JSON.stringify(output, null, 2) + '\n```' });
        return { status: 'succeeded', output: { ...output, artifact: { id: art.id, name: art.name, docId: art.docId } } };
      }
      return { status: 'succeeded', output };
    } catch (err) {
      lastError = errMsg(err);
      ec.log(`Błąd akcji: ${lastError}`);
    }
  }
  return { status: 'failed', error: lastError || 'Akcja nie powiodła się' };
};

// ---------------------------------------------------------------------------------------------
// approval gate
// ---------------------------------------------------------------------------------------------

export async function resolveApprovers(ctx: ModuleContext, run: RunRow, spec: unknown, scope?: Record<string, unknown>): Promise<Id[]> {
  const members = await ctx.identity.listMembers(run.orgId);
  const memberIds = new Set(members.map((m) => m.userId));
  const admins = members.filter((m) => m.role === 'admin' || m.role === 'owner').map((m) => m.userId);
  const starter = run.startedByKind === 'user' && run.startedById ? run.startedById : run.actingUserId;
  const out = new Set<Id>();
  const add = (v: unknown) => {
    if (v === 'project_admins' || v === 'org_admins' || v === 'admins') admins.forEach((id) => out.add(id));
    else if (v === 'starter' || v === 'workflow_starter') {
      if (starter) out.add(starter);
    } else if (v === 'task_assignee') {
      const a = taskAssignee(scope);
      if (a?.kind === 'user' && memberIds.has(a.id)) out.add(a.id);
    } else if (typeof v === 'string' && memberIds.has(v)) out.add(v);
    else if (v && typeof v === 'object' && (v as Record<string, unknown>)['kind'] === 'user') add((v as Record<string, unknown>)['id']);
  };
  if (Array.isArray(spec)) spec.forEach(add);
  else add(spec);
  if (out.size === 0 && starter && memberIds.has(starter)) out.add(starter);
  if (out.size === 0) members.filter((m) => m.role === 'owner').forEach((m) => out.add(m.userId));
  return [...out];
}

export function rejectPathExists(idx: GraphIndex, nodeId: string): boolean {
  return (idx.outgoing.get(nodeId) ?? []).some((e) => {
    const k = classifyEdge(e, 'approval');
    return (k.kind === 'decision' && k.decision === 'reject') || k.kind === 'else' || k.kind === 'expression';
  });
}

/**
 * Chat DMs need two participants: the approval request goes to the DM between the approver and the
 * person who started the run, or (when they are the same person) the agent that did the work.
 */
export function dmPeer(ec: Pick<ExecContext, 'run' | 'scope'>, approverId: Id): { kind: 'user' | 'agent'; id: Id } | null {
  const starter = ec.run.startedByKind === 'user' ? ec.run.startedById : ec.run.actingUserId;
  if (starter && starter !== approverId) return { kind: 'user', id: starter };
  const steps = (ec.scope['steps'] ?? {}) as Record<string, Record<string, unknown>>;
  const agentId = Object.values(steps)
    .filter((st) => typeof st['agentId'] === 'string' && st['status'] === 'succeeded')
    .map((st) => st['agentId'] as string)
    .at(-1);
  return agentId ? { kind: 'agent', id: agentId } : null;
}

export const approvalExecutor: Executor = async (ec) => {
  const approverIds = await resolveApprovers(ec.ctx, ec.run, ec.node.config['approvers'], ec.scope);
  const title = s(ec.input['title']) || ec.node.label || 'Akceptacja';
  const criteria = s(ec.input['criteria']);
  const required = (Array.isArray(ec.input['requiredArtifacts']) ? ec.input['requiredArtifacts'] : []).map(toStr).filter(Boolean);
  const mode = ec.input['mode'] === 'all' ? 'all' : 'any';
  const minRaw = num(ec.input['minApprovals'], 0);
  const minApprovals = minRaw > 1 ? Math.min(Math.floor(minRaw), approverIds.length) : null;
  const approval = await store.insertApproval(ec.ctx.db, {
    runId: ec.run.id,
    stepId: ec.step.id,
    orgId: ec.run.orgId,
    nodeId: ec.node.id,
    title,
    criteria,
    approverIds,
    mode,
    minApprovals: minApprovals && minApprovals > 1 ? minApprovals : null,
    requiredArtifacts: required,
  });
  await ec.setMeta({ approvalId: approval.id, approverIds });
  ec.log(
    `Czeka na decyzję: ${approverIds.length} os. zatwierdzających${mode === 'all' ? ' (wymagani wszyscy)' : minApprovals && minApprovals > 1 ? ` (wymagane ${minApprovals})` : ''}`,
  );

  const link = `/workflows/runs/${ec.run.id}`;
  await ec.ctx.bus.emit(
    'workflow.approval.requested',
    { runId: ec.run.id, nodeId: ec.node.id, approverIds, title, criteria },
    { audience: [{ users: approverIds }, { topic: `workflow.run:${ec.run.id}` }] },
  );
  await ec.ctx.bus.emit(
    'notification',
    {
      notification: {
        id: crypto.randomUUID(),
        kind: 'approval',
        title: `Do zatwierdzenia: ${title}`,
        body: `${ec.workflowName}${criteria ? ` — ${criteria.slice(0, 140)}` : ''}`,
        link,
        createdAt: new Date().toISOString(),
      },
    },
    { audience: { users: approverIds } },
  );

  // chat DM to every approver (best effort)
  const chat = ec.ctx.services.optional('chat');
  if (chat) {
    const url = `${ec.ctx.config.baseUrl.replace(/\/$/, '')}${link}`;
    const body = [
      `**Prośba o akceptację:** ${title}`,
      `Workflow: ${ec.workflowName}`,
      criteria ? `\n**Kryteria akceptacji:**\n${criteria}` : '',
      required.length ? `\n**Wymagane artefakty:** ${required.join(', ')}` : '',
      `\n[Otwórz przebieg](${url})`,
    ]
      .filter(Boolean)
      .join('\n');
    for (const userId of approverIds) {
      const peer = dmPeer(ec, userId);
      if (!peer) continue;
      try {
        const { channelId } = await chat.ensureDirectChannel({ orgId: ec.run.orgId, members: [{ kind: 'user', id: userId }, peer] });
        await chat.postMessage({
          channelId,
          author: { kind: 'system' },
          body,
          metadata: { kind: 'workflow_approval', workflowRunId: ec.run.id, workflowNodeId: ec.node.id, approvalId: approval.id },
        });
      } catch (err) {
        ec.ctx.log.warn({ err, userId, runId: ec.run.id }, 'approval DM failed');
      }
    }
  }
  return { status: 'blocked', meta: { approvalId: approval.id } };
};

// ---------------------------------------------------------------------------------------------
// human task
// ---------------------------------------------------------------------------------------------

export const humanTaskExecutor: Executor = async (ec): Promise<StepOutcome> => {
  const title = s(ec.input['title']) || ec.node.label || 'Zadanie z workflow';
  const instruction = s(ec.input['instruction']);
  const rawAssignee = ec.node.config['assignee'];
  const admins =
    rawAssignee === 'project_admins' || rawAssignee === 'org_admins'
      ? (await ec.ctx.identity.listMembers(ec.run.orgId)).filter((m) => m.role !== 'member').map((m) => m.userId)
      : [];
  const assignee = asActor(rawAssignee, ec.run, ec.scope, admins) ?? asActor(ec.input['assignee'], ec.run, ec.scope);
  const tasks = ec.ctx.services.optional('tasks');
  const projectId = s(ec.input['projectId']) || ec.run.projectId;
  if (!tasks || !projectId) {
    ec.log(!tasks ? 'Moduł zadań jest niedostępny — oznacz krok jako wykonany ręcznie.' : 'Przebieg nie ma projektu — oznacz krok jako wykonany ręcznie.');
    return { status: 'blocked', output: { title, instruction } };
  }
  const link = `${ec.ctx.config.baseUrl.replace(/\/$/, '')}/workflows/runs/${ec.run.id}`;
  const task = await tasks.createTask(
    {
      orgId: ec.run.orgId,
      projectId,
      title,
      description: [instruction, `---\nZadanie utworzone przez workflow „${ec.workflowName}” ([przebieg](${link})).`].filter(Boolean).join('\n\n'),
      assignee,
      labels: ['workflow'],
      links: [{ kind: 'workflow_run', runId: ec.run.id }],
      context: { workflowRunId: ec.run.id, workflowNodeId: ec.node.id },
    },
    { kind: 'system' },
  );
  await ec.setMeta({ taskId: task.id });
  ec.log(`Utworzono zadanie #${task.number}: ${task.title}`);
  if (assignee?.kind === 'user') {
    await ec.ctx.bus.emit(
      'notification',
      {
        notification: {
          id: crypto.randomUUID(),
          kind: 'task',
          title: `Nowe zadanie: ${title}`,
          body: ec.workflowName,
          link: `/workflows/runs/${ec.run.id}`,
          createdAt: new Date().toISOString(),
        },
      },
      { audience: { users: [assignee.id] } },
    );
  }
  return { status: 'blocked', output: { taskId: task.id, taskNumber: task.number, title }, meta: { taskId: task.id } };
};

export const EXECUTORS: Record<WorkflowNode['kind'], Executor> = {
  start: startExecutor,
  end: endExecutor,
  condition: conditionExecutor,
  agent: agentExecutor,
  action: actionExecutor,
  approval: approvalExecutor,
  human_task: humanTaskExecutor,
};

/** Render a node config against the scope (stored as the step input). */
export function renderInput(node: WorkflowNode, scope: Record<string, unknown>): { input: JsonObject; missing: string[]; errors: string[] } {
  const report = { missing: [] as string[], errors: [] as string[] };
  const cfg = { ...node.config };
  // conditions are evaluated raw (see conditionExecutor)
  if (node.kind === 'condition') return { input: cfg, ...report };
  const input = renderDeep(cfg, scope, report) as JsonObject;
  return { input, ...report };
}

