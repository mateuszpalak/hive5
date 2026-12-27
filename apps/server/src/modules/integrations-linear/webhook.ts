import { apiErrorBody, type ApiErrorBody, type Id, type IntegrationEventPayload, type JsonObject, type Task, type TaskUpdateOrigin, errorMessage, isUuid } from '@hive/contracts';
import type { WebhookRequest } from '@hive/plugin-sdk';
import { DUPLICATE_DELIVERY, moduleOff, oncePerDelivery } from '../../sdk.ts';
import { applyParsed } from './apply.ts';
import { storedLinearContext, storedLinearObject } from './stored-json.ts';
import { LINEAR, SYSTEM, type LinearDeps, type Ready, MODULE_ID } from './types.ts';

export type TaskUpdatedEvent = { task: Task; changes: (keyof Task)[]; origin?: TaskUpdateOrigin | undefined };

async function orgForWebhook(d: LinearDeps, req: WebhookRequest): Promise<Id | null> {
  const q = req.query['org'];
  if (isUuid(q)) return q;
  const orgs = await d.ctx.db<{ id: Id }[]>`SELECT id FROM orgs ORDER BY created_at LIMIT 2`;
  return orgs.length === 1 ? orgs[0]!.id : null;
}

async function forwardToAutomations(d: LinearDeps, r: Ready, orgId: Id, req: WebhookRequest): Promise<void> {
  const automations = d.ctx.services.optional('automations');
  if (!r.plugin.webhook || !automations) return;
  const events = await r.plugin.webhook.handle(r.appCtx, req).catch(() => []);
  for (const ev of events) {
    await automations
      .emitTrigger({ orgId, kind: 'webhook', source: 'linear', event: ev.event, payload: ev.payload })
      .catch((err: unknown) => d.ctx.log.warn({ err }, 'tasks/linear: emitTrigger failed'));
  }
}

export async function handleWebhook(d: LinearDeps, req: WebhookRequest): Promise<{ status: number; body: JsonObject | ApiErrorBody }> {
  const orgId = await orgForWebhook(d, req);
  if (!orgId) return { status: 400, body: apiErrorBody('bad_request', 'Missing parameter ?org=<organization ID>') };
  const r = await d.resolve(orgId);
  if (!r?.ok || !r.settings.webhookSecret || !r.plugin.taskSync.verifyWebhook(r.settings, req)) return { status: 401, body: apiErrorBody('unauthorized', 'Invalid webhook signature') };

  if (!(await d.isOn(orgId))) throw moduleOff(MODULE_ID);
  const result = await oncePerDelivery(d.ctx.db, { orgId, app: 'linear', rawBody: req.rawBody }, () => applyVerified(d, r, orgId, req));
  return { status: 200, body: result === DUPLICATE_DELIVERY ? { ok: true, duplicate: true } : result };
}

async function applyVerified(d: LinearDeps, r: Ready, orgId: Id, req: WebhookRequest): Promise<JsonObject> {
  const parsed = r.plugin.taskSync.parseWebhook(req.body ?? req.rawBody);
  if (!parsed) return { ok: true, ignored: true };
  const applied = await applyParsed(d, r, parsed);
  await forwardToAutomations(d, r, orgId, req);
  return { ok: true, event: parsed.event, result: applied };
}

export async function handleIntegrationEvent(d: LinearDeps, ev: IntegrationEventPayload): Promise<string | null> {
  if (ev.app !== 'linear') return null;
  if (!(await d.isOn(ev.orgId))) return null;
  const p = ev.payload;
  if (typeof p['type'] !== 'string' || typeof p['action'] !== 'string' || !p['data'] || typeof p['data'] !== 'object' || Array.isArray(p['data'])) return null;
  const r = await d.resolve(ev.orgId);
  if (!r || !r.ok) return null;
  return applyParsed(d, r, { action: p['action'], type: p['type'], data: p['data'] as JsonObject, url: typeof p['url'] === 'string' ? p['url'] : null, event: ev.event });
}

export async function pushStatus(d: LinearDeps, { task, changes, origin }: TaskUpdatedEvent): Promise<void> {
  if (origin !== 'hive' || task.source.kind !== 'linear' || !task.source.externalId || !changes.includes('status')) return;
  if (!(await d.isOn(task.orgId))) return;
  const r = await d.resolve(task.orgId);
  if (!r || !r.ok || !r.settings.pushStatus) return;
  const columns = await d.tasks().listColumns(task.projectId, task.boardId);
  const column = columns.find((c) => c.key === task.status);
  const lin = storedLinearContext(task.context, d.ctx.log, task.id);
  if (lin?.removed) return;
  try {
    const state = await r.plugin.taskSync.setIssueStatus(r.appCtx, {
      issueId: task.source.externalId,
      teamId: lin?.teamId ?? null,
      status: task.status,
      columnName: column?.name ?? task.status,
    });
    if (!state) return;
    const fresh = await d.tasks().getTask(task.id);
    if (fresh) {
      const freshLin = storedLinearObject(fresh.context, d.ctx.log, fresh.id);
      await d.sync().updateTask(fresh.id, { context: { ...fresh.context, linear: { ...freshLin, stateId: state.id, stateName: state.name } } }, SYSTEM, { ...LINEAR, silent: true });
    }
    await d.sync().recordActivity(task, SYSTEM, 'linear_pushed', { stateName: state.name });
  } catch (err) {
    await d.sync().recordActivity(task, SYSTEM, 'linear_push_failed', { error: errorMessage(err).slice(0, 500) });
  }
}
