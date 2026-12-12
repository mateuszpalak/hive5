import type { Id, JsonObject } from '../primitives.ts';
import type { AutomationIntegrationSummary } from '../schemas/automations.ts';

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

export interface AvailableApp {
  slug: string;
  version: string;
  name: string;
  icon: string | null;
  webhooks: string[];
}

export type AppSummary = Omit<AutomationIntegrationSummary, 'delivery'>;

export type AppActionCheckResult = { status: 'found'; output: JsonObject } | { status: 'not_found' } | { status: 'unknown'; reason: string };

export interface AppSettingsInput {
  enabled?: boolean | undefined;
  settings?: Record<string, unknown> | undefined;
}

export interface AppsService {
  availableApps(): AvailableApp[];
  appSettings(orgId: Id, app: string): Promise<AppSettingsSnapshot | null>;
  registerAppMapping(mapping: AppProjectMapping): () => void;
  withProject(orgId: Id, app: string, payload: JsonObject): Promise<JsonObject>;
  summary(orgId: Id, app: string): Promise<AppSummary>;
  list(orgId: Id): Promise<AppSummary[]>;
  save(orgId: Id, app: string, input: AppSettingsInput, actingUserId: Id): Promise<AppSummary>;
  remove(orgId: Id, app: string, actingUserId: Id): Promise<void>;
  test(orgId: Id, app: string, draft?: Record<string, unknown>): Promise<{ ok: boolean; message: string }>;
  listActions(orgId: Id): Promise<{ action: string; app: string; description: string }[]>;
  runAction(orgId: Id, action: string, input: JsonObject): Promise<JsonObject>;
  checkAction(orgId: Id, action: string, input: JsonObject, idempotencyKey: string): Promise<AppActionCheckResult>;
}
