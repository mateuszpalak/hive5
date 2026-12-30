import type { ApiErrorBody, Id, IntegrationEventPayload, JsonObject, TaskLinearProjects } from '@hive/contracts';
import type { WebhookRequest } from '@hive/plugin-sdk';
import { isModuleOn, type ModuleContext } from '../../sdk.ts';
import { resolveLinear } from './plugin.ts';
import { choicesChanged, dueOrgs, listLinearProjects, syncOnce, syncStatus } from './sync.ts';
import { MODULE_ID, type LinearDeps, type LinearSyncStatus, type Resolved, type SyncResult } from './types.ts';
import { handleIntegrationEvent, handleWebhook, pushStatus, type TaskUpdatedEvent } from './webhook.ts';

export interface LinearBridge {
  isOn(orgId: Id): Promise<boolean>;
  resolve(orgId: Id): Promise<Resolved | null>;
  syncOrg(orgId: Id): Promise<SyncResult>;
  status(orgId: Id): Promise<LinearSyncStatus>;
  projects(orgId: Id): Promise<TaskLinearProjects>;
  projectChanged(orgId: Id): Promise<void>;
  handleWebhook(req: WebhookRequest): Promise<{ status: number; body: JsonObject | ApiErrorBody }>;
  handleIntegrationEvent(ev: IntegrationEventPayload): Promise<string | null>;
  pushStatus(event: TaskUpdatedEvent): Promise<void>;
  start(tickMs?: number): void;
  stop(): void;
  tick(): Promise<void>;
}

export function createLinearBridge(ctx: ModuleContext): LinearBridge {
  const running = new Map<Id, Promise<SyncResult>>();
  let timer: ReturnType<typeof setInterval> | null = null;
  const d: LinearDeps = {
    ctx,
    tasks: () => ctx.services.tasks,
    sync: () => ctx.services.taskSync,
    isOn: (orgId) => isModuleOn(ctx, orgId, MODULE_ID),
    resolve: (orgId) => resolveLinear(ctx, orgId),
  };

  function syncOrg(orgId: Id): Promise<SyncResult> {
    const inflight = running.get(orgId);
    if (inflight) return inflight;
    const p = syncOnce(d, orgId).finally(() => running.delete(orgId));
    running.set(orgId, p);
    return p;
  }

  async function projectChanged(orgId: Id): Promise<void> {
    if (!(await d.isOn(orgId)) || !(await choicesChanged(d, orgId))) return;
    await running.get(orgId)?.catch(() => undefined);
    await syncOrg(orgId);
  }

  async function tick(): Promise<void> {
    for (const orgId of await dueOrgs(d)) {
      await syncOrg(orgId).catch((err: unknown) => ctx.log.warn({ err, orgId }, 'tasks/linear: scheduled sync failed'));
    }
  }

  return {
    isOn: d.isOn,
    resolve: d.resolve,
    syncOrg,
    status: (orgId) => syncStatus(d, orgId),
    projects: (orgId) => listLinearProjects(d, orgId),
    projectChanged,
    handleWebhook: (req) => handleWebhook(d, req),
    handleIntegrationEvent: (ev) => handleIntegrationEvent(d, ev),
    pushStatus: (ev) => pushStatus(d, ev),
    tick,
    start(tickMs = 60_000) {
      if (timer) return;
      timer = setInterval(() => void tick(), tickMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
