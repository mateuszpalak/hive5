import type { Id, JsonObject } from '../primitives.ts';

export interface EmitTriggerInput {
  orgId: Id;
  kind: 'webhook' | 'event';
  source?: string;
  event: string;
  payload: JsonObject;
  idempotencyKey?: string;
}

export interface AutomationsService {
  emitTrigger(input: EmitTriggerInput): Promise<{ runIds: Id[] }>;
}
