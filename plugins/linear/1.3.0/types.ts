import type { JsonObject } from '@hive/contracts';
import type { AppContext, AppPlugin, WebhookRequest } from '@hive/plugin-sdk';
import type { LinearSettings } from './settings.ts';

/** Linear workflow state types. */
export type LinearStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | (string & {});

export interface LinearState {
  id: string;
  name: string;
  type: LinearStateType;
  color?: string | null;
  position?: number | null;
}

/** Normalized Linear issue (from the GraphQL API or a webhook payload). */
export interface LinearIssueSnapshot {
  id: string;
  identifier: string;
  title: string;
  description: string;
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low */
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

/** Hive-side view of an issue, produced by the plugin for the tasks module. */
export interface LinearTaskFields {
  externalId: string;
  identifier: string;
  url: string;
  title: string;
  description: string;
  /** Hive column key suggestion (default columns: backlog/todo/in_progress/in_review/done) */
  status: string;
  /** Linear state name — used to match custom column names */
  stateName: string | null;
  priority: HiveTaskPriority;
  labels: string[];
  dueAt: string | null;
  assigneeEmail: string | null;
  /**
   * candidate Hive project references (slug, id, or `slug/board`), most specific first: the
   * mapped ones, then the `*` mapping and defaultProject (kept whole for servers before 1.3.0)
   */
  projectRefs: string[];
  /** 1.3.0: references from the Linear project, label or team mapping only */
  mappedProjectRefs: string[];
  /** 1.3.0: the `*` mapping and defaultProject */
  fallbackProjectRefs: string[];
  /** 1.3.0: repository references from the label mapping (repoMapping), in label order */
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

export interface ParsedLinearWebhook {
  action: 'create' | 'update' | 'remove' | (string & {});
  /** Issue, Comment, IssueLabel, Project … */
  type: string;
  data: JsonObject;
  url: string | null;
  /** Hive event name, e.g. issue.updated */
  event: string;
  webhookTimestamp: number | null;
}

/**
 * Extension used by the Hive tasks module to sync issues ⇄ tasks. Not part of the generic
 * AppPlugin contract; the tasks module duck-types `plugin.taskSync?.version === 1`.
 */
export interface LinearTaskSync {
  version: 1;
  listIssues(ctx: AppContext<LinearSettings>, opts: { updatedSince?: string | null; after?: string | null; first?: number }): Promise<LinearPage>;
  getIssue(ctx: AppContext<LinearSettings>, idOrIdentifier: string): Promise<LinearIssueSnapshot | null>;
  toTaskFields(issue: LinearIssueSnapshot, settings: LinearSettings): LinearTaskFields;
  verifyWebhook(settings: LinearSettings, req: WebhookRequest, now?: number): boolean;
  parseWebhook(body: unknown): ParsedLinearWebhook | null;
  issueFromWebhook(parsed: ParsedLinearWebhook): LinearIssueSnapshot | null;
  /** Move the Linear issue to the state matching a Hive column. Returns the new state or null when no state matches. */
  setIssueStatus(
    ctx: AppContext<LinearSettings>,
    input: { issueId: string; teamId: string | null; status: string; columnName: string },
  ): Promise<LinearState | null>;
  addComment(ctx: AppContext<LinearSettings>, input: { issueId: string; body: string }): Promise<{ id: string; url: string | null }>;
}

export type LinearAppPlugin = AppPlugin<LinearSettings> & { taskSync: LinearTaskSync };
