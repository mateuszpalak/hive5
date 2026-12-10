import type { Automation, AutomationRun, Id, IsoDate, JsonObject } from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';

export type SchedulePreset = { type: 'daily'; time: string } | { type: 'weekdays'; time: string } | { type: 'interval'; minutes: number } | { type: 'cron' };

export type CatchUpPolicy = 'skip' | 'once' | 'all';

export interface ScheduleTrigger {
  kind: 'schedule';
  cron: string;
  timezone?: string;
  preset?: SchedulePreset;
  catchUp?: CatchUpPolicy;
}

export interface WebhookTrigger {
  kind: 'webhook';
  source: string;
  event: string;
  filter?: JsonObject;
}

export interface EventTrigger {
  kind: 'event';
  event: string;
  filter?: JsonObject;
}

export interface PollTrigger {
  kind: 'poll';
  source: string;
  event: string;
  intervalSeconds: number;
  params?: JsonObject;
  dedupeKey?: string;
  filter?: JsonObject;
}

export type AutomationTriggerDef = ScheduleTrigger | WebhookTrigger | EventTrigger | PollTrigger;

interface ActionBase {
  id?: string;
}

export interface RunAgentAction extends ActionBase {
  kind: 'run_agent';
  agentId: Id;
  agentSlug?: string;
  instruction: string;
  postToChannelId?: Id;
  wait?: boolean;
  noChangesMarker?: string;
  runner?: string;
}

export interface RunWorkflowAction extends ActionBase {
  kind: 'run_workflow';
  workflowId: Id;
  workflowSlug?: string;
  context?: JsonObject;
  taskId?: string;
}

export interface CreateTaskAction extends ActionBase {
  kind: 'create_task';
  projectId: string;
  title: string;
  description?: string;
  priority?: 'none' | 'low' | 'medium' | 'high' | 'urgent';
  labels?: string[];
  startWorkflowId?: Id;
  assignee?: { kind: 'user' | 'agent'; slugOrId: string };
  dedupeKey?: string;
}

export interface PostMessageAction extends ActionBase {
  kind: 'post_message';
  channelId: Id;
  body: string;
}

export type AutomationActionDef = RunAgentAction | RunWorkflowAction | CreateTaskAction | PostMessageAction;
export type AutomationActionKind = AutomationActionDef['kind'];

export interface AutomationDef extends Omit<Automation, 'trigger' | 'actions'> {
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
  dedupeKey: string;
  createdBy: Id | null;
  catalogSlug: string | null;
  configMissing?: string[];
  lastStatus: AutomationRunStatus | null;
  runWhere: string | null;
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
  runWhere?: string | null;
}

export interface IntegrationSummary {
  slug: string;
  name: string;
  description: string;
  version: string | null;
  icon: string | null;
  available: boolean;
  configured: boolean;
  enabled: boolean;
  settings: JsonObject;
  secrets: Record<string, boolean>;
  fields: { key: string; label: string; type: string; required: boolean; help?: string; placeholder?: string; options?: { value: string; label: string }[] }[];
  webhookUrl: string;
  webhookEvents: string[];
  tools: string[];
  actions: string[];
  updatedAt: IsoDate | null;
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
    supported: boolean;
    enabled: boolean;
    intervalSeconds: number;
    defaultIntervalSeconds: number;
    pollers: PollerStatus[];
  };
}

declare module '@hive/contracts' {
  interface AutomationsService {
    createAutomation(orgId: Id, input: AutomationInput, actingUserId: Id): Promise<AutomationDef>;
    getAutomation(id: Id): Promise<AutomationDef | null>;
    listAutomations(orgId: Id): Promise<AutomationDef[]>;
    runNow(id: Id, input: { actingUserId: Id; payload?: JsonObject }): Promise<{ runId: Id }>;
    appTools(orgId: Id, slugs?: string[]): Promise<ToolDefinition[]>;
    runAppAction(orgId: Id, action: string, input: JsonObject): Promise<JsonObject>;
    listAppActions(orgId: Id): Promise<{ action: string; app: string; description: string }[]>;
    checkAppAction(orgId: Id, action: string, input: JsonObject, idempotencyKey: string): Promise<ActionCheckResult>;
  }
}

export type { CiChecksQuery, CiChecksResult } from '@hive/contracts';
export type ActionCheckResult = { status: 'found'; output: JsonObject } | { status: 'not_found' } | { status: 'unknown'; reason: string };
