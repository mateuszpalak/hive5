import type { Automation, AutomationRun, Id, IsoDate, JsonObject } from '@hive/contracts';

/**
 * Wire types of the automations API (`/api/automations`). They mirror the server module's
 * `types.ts` (supersets of the contracts' Automation / AutomationRun).
 */

export type SchedulePreset = { type: 'daily'; time: string } | { type: 'weekdays'; time: string } | { type: 'interval'; minutes: number } | { type: 'cron' };

/** missed ticks after downtime: skip / run once (default) / run all (capped) */
export type CatchUpPolicy = 'skip' | 'once' | 'all';

export type AutomationTriggerDef =
  | { kind: 'schedule'; cron: string; timezone?: string; preset?: SchedulePreset; catchUp?: CatchUpPolicy }
  | { kind: 'webhook'; source: string; event: string; filter?: JsonObject }
  | { kind: 'event'; event: string; filter?: JsonObject }
  | { kind: 'poll'; source: string; event: string; intervalSeconds: number; params?: JsonObject; dedupeKey?: string; filter?: JsonObject };

export type AutomationActionDef =
  | { id?: string; kind: 'run_agent'; agentId: Id; agentSlug?: string; instruction: string; postToChannelId?: string; wait?: boolean; noChangesMarker?: string; runner?: string }
  | { id?: string; kind: 'run_workflow'; workflowId: Id; workflowSlug?: string; context?: JsonObject; taskId?: string }
  | {
      id?: string;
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
  | { id?: string; kind: 'post_message'; channelId: string; body: string };

export type ActionKind = AutomationActionDef['kind'];
export type TriggerKind = AutomationTriggerDef['kind'];
export type RunStatus = AutomationRun['status'];

export interface AutomationDef extends Omit<Automation, 'trigger' | 'actions'> {
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
  dedupeKey: string;
  createdBy: Id | null;
  catalogSlug: string | null;
  /** marketplace automations: required settings that are still empty */
  configMissing?: string[];
  lastStatus: RunStatus | null;
  nextRunAt?: IsoDate | null;
}

export interface RunStep {
  index: number;
  kind: ActionKind;
  status: 'succeeded' | 'failed' | 'no_changes' | 'skipped';
  output: JsonObject | null;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate;
}

export interface AutomationRunRecord extends AutomationRun {
  orgId: Id;
  triggerKind: 'schedule' | 'webhook' | 'event' | 'manual' | 'poll';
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
  /** PLQ-574 (D60, b2): `device:<id>` of the owner, or null = any online device of the owner */
  runWhere?: string | null;
}

export interface EventOption {
  event: string;
  label: string;
  description?: string;
  variables: string[];
}

export interface AutomationOptions {
  /** null = the module providing the list is not available (fallback to typing an id) */
  agents: { id: Id; name: string; slug: string; avatar: string | null; role: string }[] | null;
  workflows: { id: Id; name: string; slug: string | null; projectId: Id | null }[] | null;
  channels: { id: Id; name: string }[] | null;
  members: { id: Id; name: string; email: string; avatarUrl: string | null; role: string }[];
  apps: { slug: string; name: string; icon: string | null; events: EventOption[] }[];
  events: EventOption[];
  variables: string[];
}

export interface IntegrationField {
  key: string;
  label: string;
  type: 'string' | 'secret' | 'number' | 'boolean' | 'select' | 'url' | (string & {});
  required: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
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
  fields: IntegrationField[];
  webhookUrl: string;
  webhookEvents: string[];
  tools: string[];
  actions: string[];
  updatedAt: IsoDate | null;
  delivery?: IntegrationDelivery;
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
  polling: { supported: boolean; enabled: boolean; intervalSeconds: number; defaultIntervalSeconds: number; pollers: PollerStatus[] };
}

/** State of a poll trigger (GET /api/automations/:id → poll). */
export interface PollState {
  id: Id;
  scope: 'integration' | 'automation';
  source: string;
  poller: string;
  enabled: boolean;
  intervalSeconds: number;
  lastPolledAt: IsoDate | null;
  nextPollAt: IsoDate | null;
  cursor: string | null;
  lastError: string | null;
  failures: number;
  lastEventCount: number;
  lastEventAt: IsoDate | null;
}

// Events added by the server automations module (same declaration as on the server side).
