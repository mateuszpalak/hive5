import type { Id } from '@hive/contracts';
import { createPluginKv } from '../../sdk.ts';
import { applyIssue } from './apply.ts';
import { webhookUrl } from './plugin.ts';
import { KV_STATUS, KV_WATERMARK, type LinearDeps, type LinearSyncStatus, type Ready, type SyncResult } from './types.ts';
import { errorMessage } from '@hive/contracts';

const MAX_PAGES = 50;

async function writeStatus(d: LinearDeps, orgId: Id, patch: Partial<LinearSyncStatus>): Promise<void> {
  const kv = createPluginKv(d.ctx.db, 'linear', orgId);
  const prev = (await kv.get<Partial<LinearSyncStatus>>(KV_STATUS)) ?? {};
  await kv.set(KV_STATUS, { ...prev, ...patch });
}

async function pullPages(d: LinearDeps, r: Ready, result: SyncResult): Promise<void> {
  const kv = r.appCtx.kv;
  const since = (await kv.get<string>(KV_WATERMARK)) ?? new Date(Date.now() - r.settings.initialSyncDays * 86_400_000).toISOString();
  let watermark = since;
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await r.plugin.taskSync.listIssues(r.appCtx, { updatedSince: since, after, first: 50 });
    for (const issue of res.issues) {
      try {
        result[await applyIssue(d, r, issue)]++;
      } catch (err) {
        result.skipped++;
        d.ctx.log.warn({ err, issue: issue.identifier }, 'tasks/linear: could not apply issue');
      }
      if (issue.updatedAt && issue.updatedAt > watermark) watermark = issue.updatedAt;
    }
    if (!res.hasNextPage || !res.endCursor) break;
    after = res.endCursor;
  }
  await kv.set(KV_WATERMARK, watermark);
}

export async function syncOnce(d: LinearDeps, orgId: Id): Promise<SyncResult> {
  const r = await d.resolve(orgId);
  if (!r) return { created: 0, updated: 0, skipped: 0, error: 'The Linear app is not installed' };
  if (!r.ok) {
    await writeStatus(d, orgId, { lastError: r.error, lastSyncAt: new Date().toISOString() });
    return { created: 0, updated: 0, skipped: 0, error: r.error };
  }
  const startedAt = new Date().toISOString();
  const result: SyncResult = { created: 0, updated: 0, skipped: 0, error: null };
  try {
    await pullPages(d, r, result);
  } catch (err) {
    result.error = errorMessage(err);
    d.ctx.log.warn({ err, orgId }, 'tasks/linear: sync failed');
  }
  await writeStatus(d, orgId, { lastSyncAt: startedAt, lastError: result.error, created: result.created, updated: result.updated, skipped: result.skipped });
  await d.ctx.bus.emit('task.linear.synced', { orgId, created: result.created, updated: result.updated, at: startedAt, error: result.error }, { audience: { org: orgId } });
  return result;
}

export async function syncStatus(d: LinearDeps, orgId: Id): Promise<LinearSyncStatus> {
  const kv = createPluginKv(d.ctx.db, 'linear', orgId);
  const saved = (await kv.get<Partial<LinearSyncStatus>>(KV_STATUS)) ?? {};
  const r = await d.resolve(orgId);
  return {
    installed: r !== null,
    configured: r?.ok === true,
    error: r && !r.ok ? r.error : null,
    lastSyncAt: saved.lastSyncAt ?? null,
    lastError: saved.lastError ?? null,
    created: saved.created ?? 0,
    updated: saved.updated ?? 0,
    skipped: saved.skipped ?? 0,
    pushStatus: r?.ok ? r.settings.pushStatus : false,
    syncIntervalMinutes: r?.ok ? r.settings.syncIntervalMinutes : 0,
    webhookConfigured: r?.ok ? Boolean(r.settings.webhookSecret) : false,
    webhookUrl: webhookUrl(d.ctx.config.baseUrl, orgId),
  };
}

export async function dueOrgs(d: LinearDeps): Promise<Id[]> {
  if (!d.ctx.services.has('marketplace')) return [];
  const orgs = await d.ctx.db<{ id: Id }[]>`SELECT id FROM orgs`;
  const due: Id[] = [];
  for (const { id } of orgs) {
    try {
      if (!(await d.isOn(id))) continue;
      const r = await d.resolve(id);
      if (!r || !r.ok || r.settings.syncIntervalMinutes <= 0) continue;
      const saved = (await r.appCtx.kv.get<Partial<LinearSyncStatus>>(KV_STATUS)) ?? {};
      const last = saved.lastSyncAt ? Date.parse(saved.lastSyncAt) : 0;
      if (Date.now() - last >= r.settings.syncIntervalMinutes * 60_000) due.push(id);
    } catch (err) {
      d.ctx.log.warn({ err, orgId: id }, 'tasks/linear: scheduled sync failed');
    }
  }
  return due;
}
