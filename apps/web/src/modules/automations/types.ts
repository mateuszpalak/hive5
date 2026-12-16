import type { AutomationActionDef, AutomationInputBody, AutomationRun, AutomationTriggerDef } from '@hive/contracts';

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

export type AutomationInput = AutomationInputBody;
