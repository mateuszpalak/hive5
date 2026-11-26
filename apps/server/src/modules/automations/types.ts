import type { Automation, AutomationRun, Id, IsoDate, JsonObject } from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';

/**
 * Local extensions of the shared automation contracts.
 *
 * The contract types in `@hive/contracts` are the minimum other modules rely on; the shapes
 * below are supersets of them (extra optional fields), so an `AutomationDef` is still a valid
 * `Automation`, an `AutomationRunRecord` a valid `AutomationRun`.
 */

// ---------------------------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------------------------

/** UI preset a schedule was built from (the compiled cron is always stored too). */
export type SchedulePreset =
  | { type: 'daily'; time: string }
  | { type: 'weekdays'; time: string }
  | { type: 'interval'; minutes: number }
  | { type: 'cron' };

export interface ScheduleTrigger {
  kind: 'schedule';
  /** croner pattern (5 or 6 fields); for interval presets it is "* * * * *" + preset.minutes */
  cron: string;
  timezone?: string;
  preset?: SchedulePreset;
}

export interface WebhookTrigger {
  kind: 'webhook';
  /** app plugin slug (github, sentry, linear) */
  source: string;
  /** e.g. pull_request.opened, issue.created; `*` / `pull_request.*` wildcards allowed */
  event: string;
  filter?: JsonObject;
}

export interface EventTrigger {
  kind: 'event';
  /** bus event type, e.g. task.created, chat.message.created */
  event: string;
  filter?: JsonObject;
}

export type AutomationTriggerDef = ScheduleTrigger | WebhookTrigger | EventTrigger;

// ---------------------------------------------------------------------------------------------
// Actions (every string field may use {{template}} variables from the trigger payload)
// ---------------------------------------------------------------------------------------------

interface ActionBase {
  /** optional name to reference the output in later actions: {{actions.<id>.…}} */
  id?: string;
}

export interface RunAgentAction extends ActionBase {
  kind: 'run_agent';
  /** agent id, or empty when `agentSlug` is used (catalog automations) */
  agentId: Id;
  agentSlug?: string;
  instruction: string;
  /** post the agent's answer to this channel (skipped when the agent reports "no changes") */
  postToChannelId?: Id;
  /** wait for the agent to finish (default true) */
  wait?: boolean;
  /** an answer starting with this text also means "no changes" (besides [[brak-zmian]]) */
  noChangesMarker?: string;
}

export interface RunWorkflowAction extends ActionBase {
  kind: 'run_workflow';
  workflowId: Id;
  workflowSlug?: string;
  context?: JsonObject;
  /** template resolving to a task id; defaults to the task created by an earlier action */
  taskId?: string;
}

export interface CreateTaskAction extends ActionBase {
  kind: 'create_task';
  /** project id or template (e.g. "{{projectId}}"); empty = automation/trigger project */
  projectId: string;
  title: string;
  description?: string;
  priority?: 'none' | 'low' | 'medium' | 'high' | 'urgent';
  labels?: string[];
  /** start this workflow for the new task right away (tasks service) */
  startWorkflowId?: Id;
  /** assign to a user (id) or agent (id or slug) */
  assignee?: { kind: 'user' | 'agent'; slugOrId: string };
  /** de-duplication key template for this task (used when the automation has none) */
  dedupeKey?: string;
}

export interface PostMessageAction extends ActionBase {
  kind: 'post_message';
  channelId: Id;
  body: string;
}

export type AutomationActionDef = RunAgentAction | RunWorkflowAction | CreateTaskAction | PostMessageAction;
export type AutomationActionKind = AutomationActionDef['kind'];

// ---------------------------------------------------------------------------------------------
// Automations & runs
// ---------------------------------------------------------------------------------------------

export interface AutomationDef extends Omit<Automation, 'trigger' | 'actions'> {
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
  /**
   * Template for the de-duplication key ("{{issue.id}}"). Runs with a key that already produced
   * a successful run are recorded as `no_changes` — e.g. the same Sentry issue firing twice.
   * Empty = use `payload.dedupeKey` provided by the integration (if any).
   */
  dedupeKey: string;
  createdBy: Id | null;
  /** marketplace slug when installed from the catalog */
  catalogSlug: string | null;
  /** marketplace automations: labels of required settings that are not filled in yet */
  configMissing?: string[];
  lastStatus: AutomationRunStatus | null;
  /** next scheduled fire time (schedule triggers only, computed) */
  nextRunAt?: IsoDate | null;
}

export type AutomationRunStatus = AutomationRun['status'];
export type RunTriggerKind = 'schedule' | 'webhook' | 'event' | 'manual';

export interface RunStep {
  index: number;
  kind: AutomationActionKind;
  status: 'succeeded' | 'failed' | 'no_changes' | 'skipped';
  output: JsonObject | null;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate;
}

export interface AutomationRunRecord extends AutomationRun {
  orgId: Id;
  triggerKind: RunTriggerKind;
  triggerEvent: string | null;
  dedupeKey: string | null;
  steps: RunStep[];
  /** consecutive identical "no changes" runs are collapsed into one row */
  repeatCount: number;
  lastRepeatAt: IsoDate | null;
}

export interface AutomationInput {
  name: string;
  description?: string;
  projectId?: Id | null;
  enabled?: boolean;
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
  ownerId?: Id;
  dedupeKey?: string;
  catalogSlug?: string | null;
}

// ---------------------------------------------------------------------------------------------
// Integrations (app plugins) — settings live in this module (see integrations.ts)
// ---------------------------------------------------------------------------------------------

export interface IntegrationSummary {
  slug: string;
  name: string;
  description: string;
  version: string | null;
  icon: string | null;
  available: boolean;
  configured: boolean;
  enabled: boolean;
  /** non-secret settings; secret fields are replaced by `{ set: boolean }` markers in `secrets` */
  settings: JsonObject;
  secrets: Record<string, boolean>;
  fields: { key: string; label: string; type: string; required: boolean; help?: string; placeholder?: string; options?: { value: string; label: string }[] }[];
  webhookUrl: string;
  webhookEvents: string[];
  tools: string[];
  actions: string[];
  updatedAt: IsoDate | null;
}

// ---------------------------------------------------------------------------------------------
// Contract extensions (declaration merging — no shared files edited)
// ---------------------------------------------------------------------------------------------

declare module '@hive/contracts' {
  interface AutomationsService {
    createAutomation(orgId: Id, input: AutomationInput, actingUserId: Id): Promise<AutomationDef>;
    getAutomation(id: Id): Promise<AutomationDef | null>;
    listAutomations(orgId: Id): Promise<AutomationDef[]>;
    /** run an automation now (manual/test run) */
    runNow(id: Id, input: { actingUserId: Id; payload?: JsonObject }): Promise<{ runId: Id }>;
    /** agent tools of the org's configured app integrations (github_get_pr …) */
    appTools(orgId: Id, slugs?: string[]): Promise<ToolDefinition[]>;
    /** run a workflow action of an app integration, e.g. "github.comment" */
    runAppAction(orgId: Id, action: string, input: JsonObject): Promise<JsonObject>;
    /** names of available workflow actions ("github.comment", "sentry.resolve" …) */
    listAppActions(orgId: Id): Promise<{ action: string; app: string; description: string }[]>;
  }
}
