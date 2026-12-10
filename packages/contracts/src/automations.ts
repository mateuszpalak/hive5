import type { RunnerHold } from './run-where.ts';
import type { Id, IsoDate, JsonObject } from './primitives.ts';
import type { RunProvenance } from './runs.ts';

export type AutomationTrigger =
  | { kind: 'schedule'; cron: string; timezone?: string }
  | { kind: 'webhook'; source: string; event: string; filter?: JsonObject }
  | { kind: 'event'; event: string; filter?: JsonObject }
  | AutomationPollTrigger;

export interface AutomationPollTrigger {
  kind: 'poll';
  source: string;
  event: string;
  intervalSeconds: number;
  params?: JsonObject;
  dedupeKey?: string;
  filter?: JsonObject;
}

export const AUTOMATION_POLL_MIN_INTERVAL_SECONDS = 60;
export const AUTOMATION_POLL_MAX_INTERVAL_SECONDS = 7 * 24 * 3600;

export interface AutomationPollState {
  automationId: Id;
  lastPolledAt: IsoDate | null;
  nextPollAt: IsoDate | null;
  cursor: string | null;
  lastError: string | null;
  failures: number;
}

export type AutomationAction =
  | { kind: 'run_agent'; agentId: Id; instruction: string }
  | { kind: 'run_workflow'; workflowId: Id; context?: JsonObject }
  | { kind: 'create_task'; projectId: Id; title: string; description?: string }
  | { kind: 'post_message'; channelId: Id; body: string };

export interface Automation {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  name: string;
  description: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  actions: AutomationAction[];
  ownerId: Id;
  runWhere?: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  lastRunAt: IsoDate | null;
}

export interface AutomationRun {
  id: Id;
  automationId: Id;
  status: 'running' | 'succeeded' | 'failed' | 'no_changes' | 'waiting' | 'blocked';
  runnerHold?: RunnerHold | null;
  triggerPayload: JsonObject;
  idempotencyKey?: string | null;
  output: JsonObject | null;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  provenance?: RunProvenance | null;
}
