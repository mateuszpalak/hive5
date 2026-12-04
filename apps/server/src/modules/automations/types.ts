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
export type SchedulePreset = { type: 'daily'; time: string } | { type: 'weekdays'; time: string } | { type: 'interval'; minutes: number } | { type: 'cron' };

/**
 * What to do with ticks missed while the server was down (or asleep): `skip` them, run `once`
 * (default, e.g. one digest instead of none) or run `all` of them in order (capped).
 */
export type CatchUpPolicy = 'skip' | 'once' | 'all';

export interface ScheduleTrigger {
  kind: 'schedule';
  /** croner pattern (5 or 6 fields); for interval presets it is "* * * * *" + preset.minutes */
  cron: string;
  timezone?: string;
  preset?: SchedulePreset;
  /** default 'once' */
  catchUp?: CatchUpPolicy;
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

/**
 * Periodic pull from an integration (contracts `AutomationPollTrigger`): every new item of the
 * app's poller that emits `event` fires this automation; no public webhook URL needed.
 */
export interface PollTrigger {
  kind: 'poll';
  /** app slug (github, sentry, linear) */
  source: string;
  /** event emitted by one of the app's pollers, e.g. pull_request.opened (wildcards allowed) */
  event: string;
  intervalSeconds: number;
  /** poller parameters (repos, query …); string values may use {{settings.*}} */
  params?: JsonObject;
  /** template over the item ("{{item.issue.id}}"); default: the item's dedupeKey */
  dedupeKey?: string;
  filter?: JsonObject;
}

export type AutomationTriggerDef = ScheduleTrigger | WebhookTrigger | EventTrigger | PollTrigger;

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
  /**
   * v2: where the agent runs (server | my-device | device:<id>). Ignored since D65 (kept so older
   * definitions still parse): a start by hand runs on the owner's preferred device, automatic
   * starts on the automation's "Where to run" (`AutomationDef.runWhere`, PLQ-574, D60).
   */
  runner?: string;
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
   * a successful run are recorded as `no_changes`, e.g. the same Sentry issue firing twice.
   * Empty = use `payload.dedupeKey` provided by the integration (if any).
   */
  dedupeKey: string;
  createdBy: Id | null;
  /** marketplace slug when installed from the catalog */
  catalogSlug: string | null;
  /** marketplace automations: labels of required settings that are not filled in yet */
  configMissing?: string[];
  lastStatus: AutomationRunStatus | null;
  /** PLQ-574 (D60, b2): "Where to run" for automatic starts (`device:<id>` of the owner; null = any online device of the owner) */
  runWhere: string | null;
  /** next scheduled fire time (schedule triggers only, computed) */
  nextRunAt?: IsoDate | null;
}

export type AutomationRunStatus = AutomationRun['status'];
export type RunTriggerKind = 'schedule' | 'webhook' | 'event' | 'manual' | 'poll';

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
  /** PLQ-574 (D60, b2): `device:<id>` of the owner; null / absent / 'my-device' = any online device of the owner */
  runWhere?: string | null;
}

// ---------------------------------------------------------------------------------------------
// Integrations (app plugins): settings live in this module (see integrations.ts)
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
  /** how events reach Hive5: webhooks, polling (no public URL needed) or both */
  delivery: IntegrationDelivery;
}

export type DeliveryMode = 'webhook' | 'polling' | 'webhook+polling' | 'none';

export interface PollerStatus {
  id: string;
  description: string;
  events: string[];
  enabled: boolean;
  intervalSeconds: number;
  lastPolledAt: IsoDate | null;
  nextPollAt: IsoDate | null;
  lastError: string | null;
  failures: number;
  lastEventCount: number;
  lastEventAt: IsoDate | null;
}

export interface IntegrationDelivery {
  mode: DeliveryMode;
  webhook: { configured: boolean; lastAt: IsoDate | null; lastEvent: string | null; count: number };
  polling: {
    /** the installed plugin version has pollers */
    supported: boolean;
    enabled: boolean;
    intervalSeconds: number;
    defaultIntervalSeconds: number;
    pollers: PollerStatus[];
  };
}

// ---------------------------------------------------------------------------------------------
// Contract extensions (declaration merging: no shared files edited)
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
    /**
     * Crash recovery of workflow actions: did the attempt with this idempotency key already
     * happen? (plugin `actionChecks`; `unknown` when the app cannot tell)
     */
    checkAppAction(orgId: Id, action: string, input: JsonObject, idempotencyKey: string): Promise<ActionCheckResult>;
  }
}

export type { CiChecksQuery, CiChecksResult } from '@hive/contracts';
export type ActionCheckResult = { status: 'found'; output: JsonObject } | { status: 'not_found' } | { status: 'unknown'; reason: string };
