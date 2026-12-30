import type { Actor, Id, JsonObject, TaskPriority, TasksService, TaskSyncPort } from '@hive/contracts';
import type { AppContext, AppPlugin, WebhookRequest } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';

export interface LinearSettingsShape {
  apiKey: string;
  team: string;
  webhookSecret: string;
  pushStatus: boolean;
  syncIntervalMinutes: number;
  initialSyncDays: number;
  [key: string]: unknown;
}

export interface LinearIssueLike {
  id: string;
  identifier: string;
  updatedAt: string | null;
  archivedAt: string | null;
  [key: string]: unknown;
}

export interface LinearTaskFieldsLike {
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
  mappedProjectRefs?: string[];
  fallbackProjectRefs?: string[];
  repoRefs?: string[];
  teamId: string | null;
  teamKey: string | null;
  linearProjectId: string | null;
  updatedAt: string | null;
  archived: boolean;
}

export interface ParsedWebhookLike {
  action: string;
  type: string;
  data: JsonObject;
  url: string | null;
  event: string;
}

export type Ctx = AppContext<LinearSettingsShape>;

interface LinearTaskSyncLike {
  version: 1;
  listIssues(ctx: Ctx, opts: { updatedSince?: string | null; after?: string | null; first?: number }): Promise<{ issues: LinearIssueLike[]; hasNextPage: boolean; endCursor: string | null }>;
  getIssue(ctx: Ctx, id: string): Promise<LinearIssueLike | null>;
  listProjects?(ctx: Ctx): Promise<{ id: string; name: string; status: string | null }[]>;
  toTaskFields(issue: LinearIssueLike, settings: LinearSettingsShape): LinearTaskFieldsLike;
  verifyWebhook(settings: LinearSettingsShape, req: WebhookRequest, now?: number): boolean;
  parseWebhook(body: unknown): ParsedWebhookLike | null;
  issueFromWebhook(parsed: ParsedWebhookLike): LinearIssueLike | null;
  setIssueStatus(ctx: Ctx, input: { issueId: string; teamId: string | null; status: string; columnName: string }): Promise<{ id: string; name: string } | null>;
}

export type SyncPlugin = AppPlugin<LinearSettingsShape> & { taskSync: LinearTaskSyncLike };

export function isSyncPlugin(p: unknown): p is SyncPlugin {
  const ts = (p as { taskSync?: { version?: unknown } } | null)?.taskSync;
  return !!ts && ts.version === 1;
}

export interface LinearTaskContext {
  identifier: string;
  url: string;
  stateId: string | null;
  stateName: string | null;
  teamId: string | null;
  teamKey: string | null;
  assigneeEmail: string | null;
  projectId: string | null;
  projectName: string | null;
  updatedAt: string | null;
  removed?: boolean;
}

export interface LinearSyncStatus {
  installed: boolean;
  configured: boolean;
  setupNeeded: boolean;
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

export type Resolved = { ok: true; plugin: SyncPlugin; appCtx: Ctx; settings: LinearSettingsShape } | { ok: false; reason: 'misconfigured' | 'incomplete'; error: string };
export type Ready = Extract<Resolved, { ok: true }>;

export const SYSTEM: Actor = { kind: 'system' };
export const LINEAR = { origin: 'linear' } as const;
export const KV_STATUS = 'tasks.syncStatus';
export const KV_WATERMARK = 'tasks.watermark';
export const KV_CHOICES = 'tasks.projectChoices';
export const MODULE_ID = 'integrations-linear';

export interface LinearDeps {
  ctx: ModuleContext;
  tasks(): TasksService;
  sync(): TaskSyncPort;
  isOn(orgId: Id): Promise<boolean>;
  resolve(orgId: Id): Promise<Resolved | null>;
}
