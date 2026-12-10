import { z } from 'zod';
import type { DashboardActivityItem, DashboardCounters, DashboardData, DashboardDecision, DashboardDecisionKind } from '../dashboard.ts';
import type { ProviderLimits } from '../providers.ts';
import { conforms, idSchema, isoDateSchema, knownKindArray, unvalidatedObject } from '../wire-schema.ts';

const DECISION_KINDS: Record<DashboardDecisionKind, true> = {
  workflow_gate: true,
  workflow_review: true,
  human_task: true,
  tool_approval: true,
  handoff: true,
  mention: true,
  dm: true,
  instructions_proposal: true,
  limit_pause: true,
  chain_brake: true,
  choice: true,
  plan: true,
  flow_budget: true,
};
export const DASHBOARD_DECISION_KINDS = Object.keys(DECISION_KINDS) as [DashboardDecisionKind, ...DashboardDecisionKind[]];

export const dashboardDecisionSchema = conforms<DashboardDecision>()(
  z.looseObject({
    key: z.string().max(500),
    kind: z.enum(DASHBOARD_DECISION_KINDS),
    title: z.string(),
    detail: z.string().optional(),
    link: z.string().max(2000),
    createdAt: isoDateSchema,
    projectId: idSchema.nullable().optional(),
    ref: z.record(z.string(), z.string()),
    from: z.string().optional(),
  }),
);

export const dashboardDataSchema = conforms<DashboardData>()(
  z.looseObject({
    decisions: knownKindArray(dashboardDecisionSchema, 'kind', DASHBOARD_DECISION_KINDS),
    counters: unvalidatedObject<DashboardCounters>(),
    activity: z.array(unvalidatedObject<DashboardActivityItem>()),
    limits: unvalidatedObject<ProviderLimits>().nullable(),
    teamLimits: z.looseObject({ visible: z.number(), available: z.number().nullable() }).nullable(),
    unavailable: z.array(z.string().max(200)),
    generatedAt: isoDateSchema,
  }),
);
