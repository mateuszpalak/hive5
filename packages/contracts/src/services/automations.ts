import type { Id, JsonObject } from '../primitives.ts';

export interface EmitTriggerInput {
  orgId: Id;
  kind: 'webhook' | 'event';
  source?: string;
  event: string;
  payload: JsonObject;
  idempotencyKey?: string;
}

export interface AppProjectMapping {
  app: string;
  withMapping(orgId: Id, settings: JsonObject): Promise<JsonObject>;
  withProject(orgId: Id, payload: JsonObject): Promise<JsonObject>;
  checkSettingsPatch?(orgId: Id, patch: Record<string, unknown>): Promise<void>;
}

export interface AppSettingsSnapshot {
  enabled: boolean;
  settings: JsonObject;
}

export interface AutomationsService {
  emitTrigger(input: EmitTriggerInput): Promise<{ runIds: Id[] }>;
  appSettings(orgId: Id, app: string): Promise<AppSettingsSnapshot | null>;
  registerAppMapping(mapping: AppProjectMapping): () => void;
}
