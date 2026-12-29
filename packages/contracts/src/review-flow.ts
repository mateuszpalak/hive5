import { z } from 'zod';
import type { Id } from './primitives.ts';
import { RUN_STATUSES, type RunStatus } from './runs.ts';
import { conforms, idSchema, tolerantEnum } from './wire-schema.ts';

export const FLOW_LIMITS = { flows: 3, stages: 12, stepsPerStage: 4, links: 5, title: 80, note: 160 } as const;

export const FLOW_STEP_STATES = ['new', 'changed', 'removed', 'same'] as const;
export type FlowStepState = (typeof FLOW_STEP_STATES)[number];

const L = FLOW_LIMITS;

const describedStepSchema = z.object({
  title: z.string().trim().min(1).max(L.title).describe('what happens, in the words of a person who uses the application, e.g. "Refund button"'),
  note: z.string().trim().max(L.note).optional().describe('one short detail, e.g. "Up to 500 without approval"'),
  state: z.enum(FLOW_STEP_STATES).describe('"new", "changed", "removed", or "same" for a step that only gives the context'),
  links: z
    .array(z.object({ path: z.string().trim().min(1).max(4096).describe('file from the root of the repository'), line: z.number().int().min(1).optional() }))
    .max(L.links)
    .default([])
    .describe('the changed code behind this step; required unless the state is "same"'),
});
export type DescribedFlowStep = z.infer<typeof describedStepSchema>;

export const describedFlowsSchema = z
  .array(
    z.object({
      title: z.string().trim().min(1).max(L.title).describe('what the flow is about, e.g. "Refunding an order"'),
      stages: z.array(z.array(describedStepSchema).min(1).max(L.stepsPerStage)).min(1).max(L.stages).describe('in the order they happen; a stage has one step, or several when the way splits there'),
    }),
  )
  .min(1)
  .max(L.flows);
export type DescribedFlow = z.infer<typeof describedFlowsSchema>[number];

export interface FlowLink {
  path: string;
  at: { side: 'old' | 'new'; line: number } | null;
}

export interface ReviewFlowStep {
  title: string;
  note: string | null;
  state: FlowStepState;
  links: FlowLink[];
  withoutChangedCode: boolean;
}

export interface ReviewFlow {
  runId: Id;
  agentName: string;
  flows: { title: string; stages: ReviewFlowStep[][] }[];
}

export interface ReviewFlowState {
  flow: ReviewFlow | null;
  flowAsked: { runId: Id; status: RunStatus } | null;
}

export const askReviewFlowSchema = z.object({ version: z.number().int().min(1).max(10_000), requestId: z.string().uuid() });
export type AskReviewFlow = z.infer<typeof askReviewFlowSchema>;

const stepSchema = z.looseObject({
  title: z.string(),
  note: z.string().nullable(),
  state: tolerantEnum(FLOW_STEP_STATES, 'changed'),
  links: z.array(z.looseObject({ path: z.string(), at: z.looseObject({ side: tolerantEnum(['old', 'new'], 'new'), line: z.number().int() }).nullable() })),
  withoutChangedCode: z.boolean(),
});

export const reviewFlowSchema = conforms<ReviewFlow>()(
  z.looseObject({ runId: idSchema, agentName: z.string(), flows: z.array(z.looseObject({ title: z.string(), stages: z.array(z.array(stepSchema)) })) }),
);
export const reviewFlowAskedSchema = z.looseObject({ runId: idSchema, status: tolerantEnum(RUN_STATUSES, 'failed') });
