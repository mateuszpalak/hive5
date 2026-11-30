import { apiErrorBody, type ApiErrorBody, type Actor, type Id, type JsonObject, type ProjectSettings, type TaskPriority, type UpdateTaskInput } from '@hive/contracts';
import type { AppContext, AppPlugin, WebhookRequest } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { createPluginKv } from '../../sdk.ts';
import type { TasksServiceImpl } from './service.ts';
import type { IntegrationEventPayload, TaskColumn } from './types.ts';
import { repoForRefs, routeIssue, teamMatches, type IssueTarget, type RoutingBoard } from './linear-routing.ts';

/**
 * Bridge between the `linear` app plugin and the task board:
 * - periodic pull (scheduler) and on-demand sync of Linear issues into tasks,
 * - webhook handling (signature verified by the plugin),
 * - pushing Hive5 status changes back to Linear.
 *
 * The plugin is reached through the plugin registry and its `taskSync` extension (duck-typed,
 * see plugins/linear/<ver>/types.ts). Installation + settings come from the marketplace service;
 * everything degrades to "not installed" when that module is absent.
 */

// --- local structural copy of the plugin's taskSync extension ---------------------------------

interface LinearSettingsShape {
  apiKey: string;
  team: string;
  webhookSecret: string;
  pushStatus: boolean;
  syncIntervalMinutes: number;
  initialSyncDays: number;
  [key: string]: unknown;
}

interface LinearIssueLike {
  id: string;
  identifier: string;
  updatedAt: string | null;
  archivedAt: string | null;
  [key: string]: unknown;
}

interface LinearTaskFieldsLike {
  externalId: string;
  identifier: string;
  url: string;
  title: string;
  description: string;
  status: string;
  stateName: string | null;
  priority: TaskPriority;
  labels: string[];
  dueAt: string | null;
  assigneeEmail: string | null;
  projectRefs: string[];
  /** plugin ≥ 1.3.0 (PLQ-456): mapped references only, then the fallback ones */
  mappedProjectRefs?: string[];
  fallbackProjectRefs?: string[];
  /** plugin ≥ 1.3.0 (PLQ-456): repositories from the label mapping */
  repoRefs?: string[];
  teamId: string | null;
  teamKey: string | null;
  linearProjectId: string | null;
  updatedAt: string | null;
  archived: boolean;
}

interface ParsedWebhookLike {
  action: string;
  type: string;
  data: JsonObject;
  url: string | null;
  event: string;
}

type Ctx = AppContext<LinearSettingsShape>;

interface LinearTaskSyncLike {
  version: 1;
  listIssues(ctx: Ctx, opts: { updatedSince?: string | null; after?: string | null; first?: number }): Promise<{ issues: LinearIssueLike[]; hasNextPage: boolean; endCursor: string | null }>;
  getIssue(ctx: Ctx, id: string): Promise<LinearIssueLike | null>;
  toTaskFields(issue: LinearIssueLike, settings: LinearSettingsShape): LinearTaskFieldsLike;
  verifyWebhook(settings: LinearSettingsShape, req: WebhookRequest, now?: number): boolean;
  parseWebhook(body: unknown): ParsedWebhookLike | null;
  issueFromWebhook(parsed: ParsedWebhookLike): LinearIssueLike | null;
  setIssueStatus(ctx: Ctx, input: { issueId: string; teamId: string | null; status: string; columnName: string }): Promise<{ id: string; name: string } | null>;
}

type SyncPlugin = AppPlugin<LinearSettingsShape> & { taskSync: LinearTaskSyncLike };

function isSyncPlugin(p: unknown): p is SyncPlugin {
  const ts = (p as { taskSync?: { version?: unknown } } | null)?.taskSync;
  return !!ts && ts.version === 1;
}

/** What we keep about the Linear side in task.context.linear. */
export interface LinearTaskContext {
  identifier: string;
  url: string;
  stateId: string | null;
  stateName: string | null;
  teamId: string | null;
  teamKey: string | null;
  assigneeEmail: string | null;
  updatedAt: string | null;
  removed?: boolean;
}

export interface LinearSyncStatus {
  installed: boolean;
  configured: boolean;
  error: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  created: number;
  updated: number;
  skipped: number;
  pushStatus: boolean;
  syncIntervalMinutes: number;
  webhookConfigured: boolean;
  webhookUrl: string;
}

export interface SyncResult {
  created: number;
  updated: number;
  skipped: number;
  error: string | null;
}

type Resolved = { ok: true; plugin: SyncPlugin; appCtx: Ctx; settings: LinearSettingsShape } | { ok: false; reason: 'misconfigured'; error: string };

const SYSTEM: Actor = { kind: 'system' };
const KV_STATUS = 'tasks.syncStatus';
const KV_WATERMARK = 'tasks.watermark';
const MAX_PAGES = 50;

export interface LinearBridge {
  resolve(orgId: Id): Promise<Resolved | null>;
  syncOrg(orgId: Id): Promise<SyncResult>;
  status(orgId: Id): Promise<LinearSyncStatus>;
  handleWebhook(req: WebhookRequest): Promise<{ status: number; body: JsonObject | ApiErrorBody }>;
  handleIntegrationEvent(ev: IntegrationEventPayload): Promise<string | null>;
  /** periodic scheduler: checks every `tickMs` which orgs are due for a pull */
  start(tickMs?: number): void;
  stop(): void;
  /** run one scheduler pass now (tests) */
  tick(): Promise<void>;
}

export function webhookUrl(baseUrl: string, orgId: Id): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/plugins/linear/webhook?org=${orgId}`;
}

export function resolveStatus(columns: TaskColumn[], fields: Pick<LinearTaskFieldsLike, 'status' | 'stateName'>): string {
  const first = columns[0]?.key ?? 'backlog';
  if (columns.some((c) => c.key === fields.status)) return fields.status;
  const name = fields.stateName?.trim().toLowerCase();
  if (name) {
    const byName = columns.find((c) => c.name.trim().toLowerCase() === name || c.key === name.replace(/[^a-z0-9]+/g, '_'));
    if (byName) return byName.key;
  }
  if (fields.status === 'done') return columns.find((c) => c.isDone)?.key ?? columns.at(-1)?.key ?? first;
  return first;
}

export function createLinearBridge(ctx: ModuleContext, service: TasksServiceImpl): LinearBridge {
  const { db, log } = ctx;
  const running = new Map<Id, Promise<SyncResult>>();
  let timer: ReturnType<typeof setInterval> | null = null;

  async function resolve(orgId: Id): Promise<Resolved | null> {
    const marketplace = ctx.services.optional('marketplace');
    if (!marketplace) return null;
    const installed = await marketplace.getInstalledItem({ orgId, kind: 'app', slug: 'linear' }).catch((err: unknown) => {
      log.warn({ err, orgId }, 'tasks/linear: marketplace lookup failed');
      return null;
    });
    if (!installed || !installed.installation.enabled) return null;
    let plugin: AppPlugin;
    try {
      plugin = await ctx.plugins.getApp('linear', installed.installation.version).catch(() => ctx.plugins.getApp('linear'));
    } catch (err) {
      return { ok: false, reason: 'misconfigured', error: `Nie można załadować pluginu Linear: ${(err as Error).message}` };
    }
    if (!isSyncPlugin(plugin)) return { ok: false, reason: 'misconfigured', error: 'Ta wersja pluginu Linear nie obsługuje synchronizacji zadań' };
    const raw = (await marketplace.getAppSettings({ orgId, slug: 'linear' }).catch(() => null)) ?? installed.installation.settings;
    const parsed = plugin.settingsSchema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, reason: 'misconfigured', error: `Uzupełnij ustawienia Linear: ${parsed.error.issues.map((i) => i.message).join(', ')}` };
    }
    const settings = parsed.data;
    const appCtx: Ctx = {
      orgId,
      settings,
      log: log.child({ plugin: 'linear', orgId }),
      kv: createPluginKv(db, 'linear', orgId),
      fetch: (input, init) => globalThis.fetch(input, init),
      emit: async (event, payload) => {
        await ctx.services.optional('automations')?.emitTrigger({ orgId, kind: 'webhook', source: 'linear', event, payload });
      },
    };
    return { ok: true, plugin, appCtx, settings };
  }

  async function orgProjects(orgId: Id): Promise<{ id: Id; slug: string; settings: ProjectSettings }[]> {
    return db<{ id: Id; slug: string; settings: ProjectSettings }[]>`
      SELECT id, slug, settings FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL ORDER BY created_at`;
  }

  async function orgBoards(orgId: Id): Promise<RoutingBoard[]> {
    return db<RoutingBoard[]>`
      SELECT id, project_id, slug, name, linear_team FROM task_boards WHERE org_id = ${orgId} ORDER BY position, created_at`;
  }

  /** PLQ-456 (D36): project and board of a new task (see `routeIssue` for the order). */
  async function resolveTarget(r: Extract<Resolved, { ok: true }>, fields: LinearTaskFieldsLike): Promise<IssueTarget | null> {
    const orgId = r.appCtx.orgId;
    const target = routeIssue(fields, r.settings, await orgProjects(orgId), await orgBoards(orgId));
    if (!target) log.debug({ orgId, issue: fields.identifier, team: fields.teamKey }, 'tasks/linear: no project decides for this issue, skipped');
    return target;
  }

  /** PLQ-456: the board of `projectId` linked to the issue's Linear team, if any. */
  async function teamBoard(projectId: Id, fields: Pick<LinearTaskFieldsLike, 'teamId' | 'teamKey'>): Promise<Id | null> {
    const boards = await service.listBoards(projectId);
    return boards.find((b) => teamMatches(b.linearTeam ?? null, fields))?.id ?? null;
  }

  /** PLQ-456: repository from the label mapping, when it names exactly one repository of the project. */
  async function mappedRepo(projectId: Id, fields: LinearTaskFieldsLike): Promise<Id | null> {
    if (!fields.repoRefs?.length) return null;
    return repoForRefs(fields.repoRefs, await ctx.identity.listProjectRepos(projectId));
  }

  async function userIdByEmail(orgId: Id, email: string | null): Promise<Id | null> {
    if (!email) return null;
    const [row] = await db<{ userId: Id }[]>`
      SELECT m.user_id FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ${orgId} AND lower(u.email) = ${email.toLowerCase()}`;
    return row?.userId ?? null;
  }

  function linearContext(fields: LinearTaskFieldsLike, issue: LinearIssueLike): LinearTaskContext {
    const state = issue['state'] as { id?: string } | null | undefined;
    return {
      identifier: fields.identifier,
      url: fields.url,
      stateId: state?.id ?? null,
      stateName: fields.stateName,
      teamId: fields.teamId,
      teamKey: fields.teamKey,
      assigneeEmail: fields.assigneeEmail,
      updatedAt: fields.updatedAt,
    };
  }

  async function applyIssue(r: Extract<Resolved, { ok: true }>, issue: LinearIssueLike): Promise<'created' | 'updated' | 'skipped'> {
    const orgId = r.appCtx.orgId;
    const fields = r.plugin.taskSync.toTaskFields(issue, r.settings);
    if (await service.isTombstoned(orgId, 'linear', fields.externalId)) return 'skipped';
    const lin = linearContext(fields, issue);
    const existing = await service.findBySource(orgId, 'linear', fields.externalId);

    if (existing) {
      const prev = (existing.context['linear'] ?? null) as LinearTaskContext | null;
      if (prev?.updatedAt && fields.updatedAt && prev.updatedAt >= fields.updatedAt && prev.stateId === lin.stateId) return 'skipped';
      const patch: UpdateTaskInput = {
        title: fields.title,
        description: fields.description,
        priority: fields.priority,
        labels: fields.labels,
        dueAt: fields.dueAt,
        context: { ...existing.context, linear: { ...lin } as unknown as JsonObject },
      };
      // PLQ-456 (D36): the issue moved to another Linear team → the task follows to the board of
      // that team in the same project (when there is one); otherwise it stays where it is.
      let boardId = existing.boardId;
      if (prev && (prev.teamId ?? null) !== (lin.teamId ?? null) && (lin.teamId || lin.teamKey)) {
        const target = await teamBoard(existing.projectId, fields);
        if (target && target !== existing.boardId) {
          patch.boardId = target;
          boardId = target;
        }
      }
      // Only follow Linear's state when it actually changed there — a Hive-only column without a
      // Linear counterpart must not be reverted by every pull. Columns are the task's board's
      // (states per board).
      if (!prev || prev.stateId !== lin.stateId || boardId !== existing.boardId) {
        const columns = await service.listColumns(existing.projectId, boardId);
        patch.status = resolveStatus(columns, fields);
      }
      // PLQ-456: a label mapped to a repository fills an empty task repository, never replaces one.
      // Only when the labels changed in Linear, so a repository a person cleared is not refilled by
      // every later update of the issue.
      const labelsChanged = existing.labels.length !== fields.labels.length || existing.labels.some((l, i) => l !== fields.labels[i]);
      if (!existing.repoId && labelsChanged) {
        const repoId = await mappedRepo(existing.projectId, fields);
        if (repoId) patch.repoId = repoId;
      }
      if (!prev || prev.assigneeEmail !== fields.assigneeEmail) {
        const uid = await userIdByEmail(orgId, fields.assigneeEmail);
        if (uid) patch.assignee = { kind: 'user', id: uid };
        else if (!fields.assigneeEmail && existing.assignee?.kind === 'user') patch.assignee = null;
      }
      await service.updateTask(existing.id, patch, SYSTEM, { origin: 'linear' });
      return 'updated';
    }

    if (fields.archived) return 'skipped';
    const target = await resolveTarget(r, fields);
    if (!target) return 'skipped';
    const { projectId } = target;
    const boardId = target.boardId ?? undefined;
    const columns = await service.listColumns(projectId, boardId);
    const uid = await userIdByEmail(orgId, fields.assigneeEmail);
    const repoId = await mappedRepo(projectId, fields);
    const task = await service.createTask(
      {
        orgId,
        projectId,
        ...(boardId ? { boardId } : {}),
        ...(repoId ? { repoId } : {}),
        title: fields.title,
        description: fields.description,
        status: resolveStatus(columns, fields),
        priority: fields.priority,
        labels: fields.labels,
        dueAt: fields.dueAt,
        assignee: uid ? { kind: 'user', id: uid } : null,
        source: { kind: 'linear', externalId: fields.externalId, url: fields.url },
        context: { linear: lin as unknown as JsonObject },
        links: [{ kind: 'url', url: fields.url, title: `Linear ${fields.identifier}` }],
      },
      SYSTEM,
      { origin: 'linear' },
    );
    await service.recordActivity(task, SYSTEM, 'linear_synced', { identifier: fields.identifier });
    return 'created';
  }

  async function writeStatus(orgId: Id, patch: Partial<LinearSyncStatus>): Promise<void> {
    const kv = createPluginKv(db, 'linear', orgId);
    const prev = (await kv.get<Partial<LinearSyncStatus>>(KV_STATUS)) ?? {};
    await kv.set(KV_STATUS, { ...prev, ...patch });
  }

  async function doSync(orgId: Id): Promise<SyncResult> {
    const r = await resolve(orgId);
    if (!r) return { created: 0, updated: 0, skipped: 0, error: 'Aplikacja Linear nie jest zainstalowana' };
    if (!r.ok) {
      await writeStatus(orgId, { lastError: r.error, lastSyncAt: new Date().toISOString() });
      return { created: 0, updated: 0, skipped: 0, error: r.error };
    }
    const startedAt = new Date().toISOString();
    const result: SyncResult = { created: 0, updated: 0, skipped: 0, error: null };
    const kv = r.appCtx.kv;
    const since = (await kv.get<string>(KV_WATERMARK)) ?? new Date(Date.now() - r.settings.initialSyncDays * 86_400_000).toISOString();
    let watermark = since;
    try {
      let after: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await r.plugin.taskSync.listIssues(r.appCtx, { updatedSince: since, after, first: 50 });
        for (const issue of res.issues) {
          try {
            result[await applyIssue(r, issue)]++;
          } catch (err) {
            result.skipped++;
            log.warn({ err, issue: issue.identifier }, 'tasks/linear: could not apply issue');
          }
          if (issue.updatedAt && issue.updatedAt > watermark) watermark = issue.updatedAt;
        }
        if (!res.hasNextPage || !res.endCursor) break;
        after = res.endCursor;
      }
      await kv.set(KV_WATERMARK, watermark);
    } catch (err) {
      result.error = (err as Error).message;
      log.warn({ err, orgId }, 'tasks/linear: sync failed');
    }
    await writeStatus(orgId, { lastSyncAt: startedAt, lastError: result.error, created: result.created, updated: result.updated, skipped: result.skipped });
    await ctx.bus.emit('task.linear.synced', { orgId, created: result.created, updated: result.updated, at: startedAt, error: result.error }, { audience: { org: orgId } });
    return result;
  }

  function syncOrg(orgId: Id): Promise<SyncResult> {
    const inflight = running.get(orgId);
    if (inflight) return inflight;
    const p = doSync(orgId).finally(() => running.delete(orgId));
    running.set(orgId, p);
    return p;
  }

  async function status(orgId: Id): Promise<LinearSyncStatus> {
    const kv = createPluginKv(db, 'linear', orgId);
    const saved = (await kv.get<Partial<LinearSyncStatus>>(KV_STATUS)) ?? {};
    const r = await resolve(orgId);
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
      webhookUrl: webhookUrl(ctx.config.baseUrl, orgId),
    };
  }

  async function orgForWebhook(req: WebhookRequest): Promise<Id | null> {
    const q = req.query['org'];
    if (q && /^[0-9a-f-]{36}$/i.test(q)) return q;
    // single-org installs may omit ?org=
    const orgs = await db<{ id: Id }[]>`SELECT id FROM orgs ORDER BY created_at LIMIT 2`;
    return orgs.length === 1 ? orgs[0]!.id : null;
  }

  async function handleWebhook(req: WebhookRequest): Promise<{ status: number; body: JsonObject | ApiErrorBody }> {
    const orgId = await orgForWebhook(req);
    if (!orgId) return { status: 400, body: apiErrorBody('bad_request', 'Brak parametru ?org=<ID organizacji>') };
    const r = await resolve(orgId);
    if (!r) return { status: 404, body: apiErrorBody('not_found', 'Aplikacja Linear nie jest zainstalowana') };
    if (!r.ok) return { status: 409, body: apiErrorBody('misconfigured', r.error) };
    if (!r.settings.webhookSecret) return { status: 401, body: apiErrorBody('unauthorized', 'Webhook Linear nie ma skonfigurowanego sekretu') };
    if (!r.plugin.taskSync.verifyWebhook(r.settings, req)) return { status: 401, body: apiErrorBody('unauthorized', 'Niepoprawny podpis webhooka') };

    const parsed = r.plugin.taskSync.parseWebhook(req.body ?? req.rawBody);
    if (!parsed) return { status: 200, body: { ok: true, ignored: true } };

    const applied = await applyParsed(r, parsed);

    // feed automations (kind=webhook, source=linear) with the plugin's normalized events
    if (r.plugin.webhook) {
      const automations = ctx.services.optional('automations');
      if (automations) {
        const events = await r.plugin.webhook.handle(r.appCtx, req).catch(() => []);
        for (const ev of events) {
          await automations
            .emitTrigger({ orgId, kind: 'webhook', source: 'linear', event: ev.event, payload: ev.payload })
            .catch((err: unknown) => log.warn({ err }, 'tasks/linear: emitTrigger failed'));
        }
      }
    }
    return { status: 200, body: { ok: true, event: parsed.event, result: applied } };
  }

  async function applyParsed(r: Extract<Resolved, { ok: true }>, parsed: ParsedWebhookLike): Promise<string> {
    try {
      if (parsed.type === 'Issue') return await applyIssueEvent(r, parsed);
      if (parsed.type === 'Comment') return await applyCommentEvent(r, parsed);
      return 'ignored';
    } catch (err) {
      log.warn({ err, event: parsed.event }, 'tasks/linear: webhook apply failed');
      return 'error';
    }
  }

  /** Events verified by the marketplace endpoint (/webhooks/linear/<orgId>) arrive as `integration.event`. */
  async function handleIntegrationEvent(ev: IntegrationEventPayload): Promise<string | null> {
    if (ev.app !== 'linear') return null;
    const p = ev.payload;
    if (typeof p['type'] !== 'string' || typeof p['action'] !== 'string' || !p['data'] || typeof p['data'] !== 'object' || Array.isArray(p['data'])) return null;
    const r = await resolve(ev.orgId);
    if (!r || !r.ok) return null;
    return applyParsed(r, { action: p['action'], type: p['type'], data: p['data'] as JsonObject, url: typeof p['url'] === 'string' ? p['url'] : null, event: ev.event });
  }

  async function applyIssueEvent(r: Extract<Resolved, { ok: true }>, parsed: ParsedWebhookLike): Promise<string> {
    const id = typeof parsed.data['id'] === 'string' ? parsed.data['id'] : null;
    if (!id) return 'skipped';
    if (parsed.action === 'remove') {
      const task = await service.findBySource(r.appCtx.orgId, 'linear', id);
      if (!task) return 'skipped';
      const lin = (task.context['linear'] ?? {}) as JsonObject;
      await service.updateTask(task.id, { context: { ...task.context, linear: { ...lin, removed: true } } }, SYSTEM, { origin: 'linear', silent: true });
      await service.recordActivity(task, SYSTEM, 'linear_removed', { identifier: (lin['identifier'] as string | undefined) ?? id });
      return 'removed';
    }
    // Prefer a fresh API read (webhook payloads lack e.g. assignee e-mails); fall back to the payload.
    let issue: LinearIssueLike | null = null;
    try {
      issue = await r.plugin.taskSync.getIssue(r.appCtx, id);
    } catch (err) {
      log.debug({ err }, 'tasks/linear: issue fetch failed, using webhook payload');
    }
    issue ??= r.plugin.taskSync.issueFromWebhook(parsed);
    if (!issue) return 'skipped';
    return applyIssue(r, issue);
  }

  async function applyCommentEvent(r: Extract<Resolved, { ok: true }>, parsed: ParsedWebhookLike): Promise<string> {
    if (parsed.action !== 'create') return 'skipped';
    const d = parsed.data;
    const issueId = typeof d['issueId'] === 'string' ? d['issueId'] : typeof (d['issue'] as JsonObject | undefined)?.['id'] === 'string' ? ((d['issue'] as JsonObject)['id'] as string) : null;
    const body = typeof d['body'] === 'string' ? d['body'] : '';
    const commentId = typeof d['id'] === 'string' ? d['id'] : null;
    if (!issueId || !body.trim() || !commentId) return 'skipped';
    const task = await service.findBySource(r.appCtx.orgId, 'linear', issueId);
    if (!task) return 'skipped';
    const existing = await service.listComments(task.id);
    if (existing.some((c) => c.metadata['linearCommentId'] === commentId)) return 'skipped';
    const author = (d['user'] as JsonObject | undefined)?.['name'];
    await service.addComment(task.id, body, SYSTEM, { source: 'linear', linearCommentId: commentId, ...(typeof author === 'string' ? { author } : {}) });
    return 'commented';
  }

  // push Hive5 → Linear status changes
  service.onAfterUpdate(async ({ task, changes, origin }) => {
    if (origin !== 'hive' || task.source.kind !== 'linear' || !task.source.externalId || !changes.includes('status')) return;
    const r = await resolve(task.orgId);
    if (!r || !r.ok || !r.settings.pushStatus) return;
    const columns = await service.listColumns(task.projectId, task.boardId);
    const column = columns.find((c) => c.key === task.status);
    const lin = (task.context['linear'] ?? null) as LinearTaskContext | null;
    if (lin?.removed) return;
    try {
      const state = await r.plugin.taskSync.setIssueStatus(r.appCtx, {
        issueId: task.source.externalId,
        teamId: lin?.teamId ?? null,
        status: task.status,
        columnName: column?.name ?? task.status,
      });
      if (!state) return;
      const fresh = await service.getTask(task.id);
      if (fresh) {
        const freshLin = (fresh.context['linear'] ?? {}) as JsonObject;
        await service.updateTask(fresh.id, { context: { ...fresh.context, linear: { ...freshLin, stateId: state.id, stateName: state.name } } }, SYSTEM, { origin: 'linear', silent: true });
      }
      await service.recordActivity(task, SYSTEM, 'linear_pushed', { stateName: state.name });
    } catch (err) {
      await service.recordActivity(task, SYSTEM, 'linear_push_failed', { error: (err as Error).message.slice(0, 500) });
    }
  });

  async function tick(): Promise<void> {
    if (!ctx.services.has('marketplace')) return;
    const orgs = await db<{ id: Id }[]>`SELECT id FROM orgs`;
    for (const { id } of orgs) {
      try {
        const r = await resolve(id);
        if (!r || !r.ok || r.settings.syncIntervalMinutes <= 0) continue;
        const saved = (await r.appCtx.kv.get<Partial<LinearSyncStatus>>(KV_STATUS)) ?? {};
        const last = saved.lastSyncAt ? Date.parse(saved.lastSyncAt) : 0;
        if (Date.now() - last < r.settings.syncIntervalMinutes * 60_000) continue;
        await syncOrg(id);
      } catch (err) {
        log.warn({ err, orgId: id }, 'tasks/linear: scheduled sync failed');
      }
    }
  }

  return {
    resolve,
    syncOrg,
    status,
    handleWebhook,
    handleIntegrationEvent,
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
