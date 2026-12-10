import type { Id, JsonObject } from '../primitives.ts';
import type { CiChecksQuery, CiChecksResult } from '../gates.ts';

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
  githubAccess(orgId: Id, projectId: Id): Promise<{ repo: string | null; token: string | null }>;
  ciChecks?(orgId: Id, query: CiChecksQuery): Promise<CiChecksResult>;
}
