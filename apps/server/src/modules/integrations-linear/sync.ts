import type { Id, TaskLinearProjects } from '@hive/contracts';
import { createPluginKv } from '../../sdk.ts';
import { applyIssue, orgProjects } from './apply.ts';
import { webhookUrl } from './plugin.ts';
import { chosenLinearProjects, hiddenInProject } from './routing.ts';
import { storedLinearContext } from './stored-json.ts';
import { KV_CHOICES, KV_STATUS, KV_WATERMARK, type LinearDeps, type LinearSyncStatus, type Ready, type SyncResult } from './types.ts';
import { errorMessage } from '@hive/contracts';

const MAX_PAGES = 50;

async function writeStatus(d: LinearDeps, orgId: Id, patch: Partial<LinearSyncStatus>): Promise<void> {
  const kv = createPluginKv(d.ctx.db, 'linear', orgId);
  const prev = (await kv.get<Partial<LinearSyncStatus>>(KV_STATUS)) ?? {};
  await kv.set(KV_STATUS, { ...prev, ...patch });
}

type Choices = Record<Id, string>;

async function readChoices(d: LinearDeps, orgId: Id): Promise<{ current: Choices; changed: boolean }> {
  const saved = (await createPluginKv(d.ctx.db, 'linear', orgId).get<Choices>(KV_CHOICES)) ?? {};
  const projects = await orgProjects(d, orgId);
  const current: Choices = Object.fromEntries(projects.map((p) => [p.id, chosenLinearProjects(p.settings).sort().join(',')]).filter(([, chosen]) => chosen));
  const changed = projects.some((p) => (current[p.id] ?? '') !== (saved[p.id] ?? ''));
  return { current, changed };
}

export const choicesChanged = async (d: LinearDeps, orgId: Id): Promise<boolean> => (await readChoices(d, orgId)).changed;

async function applyVisibility(d: LinearDeps, orgId: Id): Promise<void> {
  const projects = await orgProjects(d, orgId);
  for (const project of projects) {
    const tasks = await d.sync().listBySource(project.id, 'linear');
    const wrong = tasks.filter((task) => hiddenInProject(project.id, storedLinearContext(task.context, d.ctx.log, task.id)?.projectId, projects) !== (task.hidden ?? false));
    await d.sync().setHidden(
      wrong.filter((task) => !task.hidden).map((task) => task.id),
      true,
    );
    await d.sync().setHidden(
      wrong.filter((task) => task.hidden).map((task) => task.id),
      false,
    );
  }
}

async function pullPages(d: LinearDeps, r: Ready, result: SyncResult, full: boolean): Promise<void> {
  const kv = r.appCtx.kv;
  const since = (full ? undefined : await kv.get<string>(KV_WATERMARK)) ?? new Date(Date.now() - r.settings.initialSyncDays * 86_400_000).toISOString();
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
    const choices = await readChoices(d, orgId);
    if (choices.changed) await applyVisibility(d, orgId);
    await pullPages(d, r, result, choices.changed);
    if (choices.changed) await r.appCtx.kv.set(KV_CHOICES, choices.current);
  } catch (err) {
    result.error = errorMessage(err);
    d.ctx.log.warn({ err, orgId }, 'tasks/linear: sync failed');
  }
  await writeStatus(d, orgId, { lastSyncAt: startedAt, lastError: result.error, created: result.created, updated: result.updated, skipped: result.skipped });
  await d.ctx.bus.emit('task.linear.synced', { orgId, created: result.created, updated: result.updated, at: startedAt, error: result.error }, { audience: { org: orgId } });
  return result;
}

const CLOSED_PROJECT = new Set(['completed', 'canceled']);

export async function listLinearProjects(d: LinearDeps, orgId: Id): Promise<TaskLinearProjects> {
  const r = await d.resolve(orgId);
  if (!r?.ok) return { projects: [], problem: 'not_connected', message: r?.error ?? null };
  if (!r.plugin.taskSync.listProjects) return { projects: [], problem: 'outdated', message: null };
  try {
    const found = await r.plugin.taskSync.listProjects(r.appCtx);
    const projects = found.map((p) => ({ id: p.id, name: p.name, closed: CLOSED_PROJECT.has(p.status ?? '') }));
    projects.sort((a, b) => Number(a.closed) - Number(b.closed) || a.name.localeCompare(b.name));
    return { projects, problem: null, message: null };
  } catch (err) {
    d.ctx.log.warn({ err, orgId }, 'tasks/linear: could not list the projects');
    return { projects: [], problem: 'failed', message: errorMessage(err) };
  }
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
