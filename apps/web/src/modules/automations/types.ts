import type { AutomationActionDef, AutomationRun, AutomationTriggerDef, Id } from '@hive/contracts';

export type {
  AutomationActionDef,
  AutomationDef,
  AutomationDeliveryMode as DeliveryMode,
  AutomationEventOption as EventOption,
  AutomationCatchUpPolicy as CatchUpPolicy,
  AutomationIntegrationDelivery as IntegrationDelivery,
  AutomationIntegrationField as IntegrationField,
  AutomationIntegrationSummary as IntegrationSummary,
  AutomationOptions,
  AutomationPollerStatus as PollerStatus,
  AutomationPollView as PollState,
  AutomationRunRecord,
  AutomationRunStep as RunStep,
  AutomationSchedulePreset as SchedulePreset,
  AutomationTriggerDef,
} from '@hive/contracts';

export type ActionKind = AutomationActionDef['kind'];
export type TriggerKind = AutomationTriggerDef['kind'];
export type RunStatus = AutomationRun['status'];

export interface AutomationInput {
  name: string;
  description?: string;
  projectId?: Id | null;
  enabled?: boolean;
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
  ownerId?: Id;
  dedupeKey?: string;
  runWhere?: string | null;
}
