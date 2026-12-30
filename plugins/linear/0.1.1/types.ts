import type { JsonObject } from '@hive/contracts';
import type { AppContext, AppPlugin, WebhookRequest } from '@hive/plugin-sdk';
import type { LinearSettings } from './settings.ts';

export type LinearStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | (string & {});

export interface LinearState {
  id: string;
  name: string;
  type: LinearStateType;
  color?: string | null;
  position?: number | null;
}

export interface LinearIssueSnapshot {
  id: string;
  identifier: string;
  title: string;
  description: string;
  priority: number;
  url: string;
  createdAt: string | null;
  updatedAt: string | null;
  archivedAt: string | null;
  dueDate: string | null;
  state: LinearState | null;
  team: { id: string; key: string; name: string } | null;
  project: { id: string; name: string } | null;
  labels: string[];
  assignee: { id: string; name: string; email: string | null } | null;
}

export type HiveTaskPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';

export interface LinearTaskFields {
  externalId: string;
  identifier: string;
  url: string;
  title: string;
  description: string;
  status: string;
  stateName: string | null;
  priority: HiveTaskPriority;
  labels: string[];
  dueAt: string | null;
  assigneeEmail: string | null;
  projectRefs: string[];
  mappedProjectRefs: string[];
  fallbackProjectRefs: string[];
  repoRefs: string[];
  teamId: string | null;
  teamKey: string | null;
  linearProjectId: string | null;
  updatedAt: string | null;
  archived: boolean;
}

export interface LinearPage {
  issues: LinearIssueSnapshot[];
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface LinearProject {
  id: string;
  name: string;
  status: string | null;
}

export interface ParsedLinearWebhook {
  action: 'create' | 'update' | 'remove' | (string & {});
  type: string;
  data: JsonObject;
  url: string | null;
  event: string;
  webhookTimestamp: number | null;
}

export interface LinearTaskSync {
  version: 1;
  listIssues(ctx: AppContext<LinearSettings>, opts: { updatedSince?: string | null; after?: string | null; first?: number }): Promise<LinearPage>;
  getIssue(ctx: AppContext<LinearSettings>, idOrIdentifier: string): Promise<LinearIssueSnapshot | null>;
  listProjects(ctx: AppContext<LinearSettings>): Promise<LinearProject[]>;
  toTaskFields(issue: LinearIssueSnapshot, settings: LinearSettings): LinearTaskFields;
  verifyWebhook(settings: LinearSettings, req: WebhookRequest, now?: number): boolean;
  parseWebhook(body: unknown): ParsedLinearWebhook | null;
  issueFromWebhook(parsed: ParsedLinearWebhook): LinearIssueSnapshot | null;
  setIssueStatus(
    ctx: AppContext<LinearSettings>,
    input: { issueId: string; teamId: string | null; status: string; columnName: string },
  ): Promise<LinearState | null>;
  addComment(ctx: AppContext<LinearSettings>, input: { issueId: string; body: string }): Promise<{ id: string; url: string | null }>;
}

export type LinearAppPlugin = AppPlugin<LinearSettings> & { taskSync: LinearTaskSync };
