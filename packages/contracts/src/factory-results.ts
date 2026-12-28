import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { UsageTotals } from './agents-v3.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const FACTORY_PERIOD_DAYS = [7, 30, 90, 365] as const;
export type FactoryPeriodDays = (typeof FACTORY_PERIOD_DAYS)[number];
export const FACTORY_MAX_PERIOD_DAYS = 366;

export const FACTORY_MIN_SAMPLE = 10;

export const FACTORY_MEASURES = ['merged', 'lead_time', 'cost', 'first_time', 'rework', 'waiting'] as const;
export type FactoryMeasure = (typeof FACTORY_MEASURES)[number];

export const PULL_REQUEST_STATES = ['open', 'merged', 'closed'] as const;
export type PullRequestState = (typeof PULL_REQUEST_STATES)[number];

export const PULL_REQUEST_RUN_LINKS = ['created', 'branch', 'flow', 'trigger'] as const;
export type PullRequestRunLink = (typeof PULL_REQUEST_RUN_LINKS)[number];

export const REWORK_CAUSES = ['gate_rejected', 'decision_changed', 'result_revised', 'review_loop'] as const;
export type ReworkCause = (typeof REWORK_CAUSES)[number];

export interface WorkflowRunFacts {
  usage: UsageTotals;
  revisedAt: IsoDate[];
  approvalWaits: { from: IsoDate; to: IsoDate | null }[];
}

export interface FactoryMedian {
  median: number | null;
  count: number;
  leftOut: number;
}

export interface FactoryResults {
  scope: 'mine' | 'org';
  from: IsoDate;
  to: IsoDate;
  recordedSince: IsoDate;
  merged: number;
  closedUnmerged: number;
  open: number;
  unchecked: number;
  notCounted: number;
  leadTimeMs: FactoryMedian;
  costUsd: FactoryMedian & { partial: number };
  firstTime: { accepted: number; ended: number; leftOut: number };
  rework: FactoryMedian & { total: number; causes: Record<ReworkCause, number> };
  waitingMs: FactoryMedian;
}

export interface FactoryResultRun {
  id: Id;
  workflowName: string;
  startedAt: IsoDate;
  link: PullRequestRunLink;
}

export interface FactoryResultPullRequest {
  id: Id;
  repo: string;
  number: number;
  url: string | null;
  state: PullRequestState;
  endedAt: IsoDate;
  leadTimeMs: number;
  costUsd: number | null;
  costPartial: boolean;
  rework: number | null;
  waitingMs: number | null;
  runs: FactoryResultRun[];
  hiddenRuns: number;
}

export interface FactoryResultList {
  measure: FactoryMeasure;
  pullRequests: FactoryResultPullRequest[];
  more: number;
  hiddenPullRequests: number;
}

const count = z.number().int().nonnegative();
const medianShape = { median: z.number().nullable(), count, leftOut: count };

export const factoryResultsSchema = conforms<FactoryResults>()(
  z.looseObject({
    scope: tolerantEnum(['mine', 'org'], 'mine'),
    from: isoDateSchema,
    to: isoDateSchema,
    recordedSince: isoDateSchema,
    merged: count,
    closedUnmerged: count,
    open: count,
    unchecked: count,
    notCounted: count,
    leadTimeMs: z.looseObject(medianShape),
    costUsd: z.looseObject({ ...medianShape, partial: count }),
    firstTime: z.looseObject({ accepted: count, ended: count, leftOut: count }),
    rework: z.looseObject({ ...medianShape, total: count, causes: z.looseObject({ gate_rejected: count, decision_changed: count, result_revised: count, review_loop: count }) }),
    waitingMs: z.looseObject(medianShape),
  }),
);

export const factoryResultListSchema = conforms<FactoryResultList>()(
  z.looseObject({
    measure: tolerantEnum(FACTORY_MEASURES, 'merged'),
    pullRequests: z.array(
      z.looseObject({
        id: idSchema,
        repo: z.string(),
        number: count,
        url: z.string().nullable(),
        state: tolerantEnum(PULL_REQUEST_STATES, 'open'),
        endedAt: isoDateSchema,
        leadTimeMs: z.number(),
        costUsd: z.number().nullable(),
        costPartial: z.boolean(),
        rework: count.nullable(),
        waitingMs: z.number().nullable(),
        runs: z.array(z.looseObject({ id: idSchema, workflowName: z.string(), startedAt: isoDateSchema, link: tolerantEnum(PULL_REQUEST_RUN_LINKS, 'branch') })),
        hiddenRuns: count,
      }),
    ),
    more: count,
    hiddenPullRequests: count,
  }),
);
