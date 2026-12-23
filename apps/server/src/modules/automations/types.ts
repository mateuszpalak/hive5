import type {
  AppSummary,
  AutomationCatchUpPolicy,
  AutomationDef as WireAutomationDef,
  AutomationIntegrationDelivery,
  AutomationPollerStatus,
  AutomationPollTriggerDef,
  AutomationRun,
  AutomationRunRecord,
  AutomationRunStep,
  AutomationSchedulePreset,
  AutomationScheduleTrigger,
  AutomationInput,
  Id,
  JsonObject,
} from '@hive/contracts';

export type { AutomationActionDef, AutomationInput, AutomationRunRecord, AutomationTriggerDef } from '@hive/contracts';

export type SchedulePreset = AutomationSchedulePreset;
export type CatchUpPolicy = AutomationCatchUpPolicy;
export type ScheduleTrigger = AutomationScheduleTrigger;
export type PollTrigger = AutomationPollTriggerDef;

export type AutomationDef = WireAutomationDef & { runWhere: string | null };

export type OwnedRunRecord = AutomationRunRecord & { ownerId: Id | null };

export type AutomationRunStatus = AutomationRun['status'];
export type RunTriggerKind = AutomationRunRecord['triggerKind'];
export type RunStep = AutomationRunStep;

export type PollerStatus = AutomationPollerStatus;
export type IntegrationDelivery = AutomationIntegrationDelivery;
export type IntegrationSummary = AppSummary & { delivery: IntegrationDelivery };

declare module '@hive/contracts' {
  interface AutomationsService {
    createAutomation(orgId: Id, input: AutomationInput, actingUserId: Id): Promise<AutomationDef>;
    getAutomation(id: Id): Promise<AutomationDef | null>;
    listAutomations(orgId: Id): Promise<AutomationDef[]>;
    runNow(id: Id, input: { actingUserId: Id; payload?: JsonObject }): Promise<{ runId: Id }>;
  }
}
