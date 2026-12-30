import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import { conforms, droppable, idSchema, isoDateSchema, knownKindArray, tolerantEnum } from './wire-schema.ts';
import type { WorkflowRunStatus } from './workflows.ts';

export const TASK_STAGES = ['plan', 'build', 'review', 'qa', 'pr', 'deploy'] as const;
export type TaskStage = (typeof TASK_STAGES)[number];

export const TASK_STAGE_STATES = ['todo', 'working', 'waiting', 'blocked', 'failed', 'stopped', 'open', 'closed', 'done', 'skipped'] as const;
export type TaskStageState = (typeof TASK_STAGE_STATES)[number];

export interface TaskStageView {
  stage: TaskStage;
  state: TaskStageState;
}

export interface TaskCurrentStage {
  stage: TaskStage | null;
  state: TaskStageState;
}

export const TASK_WAITING_KINDS = ['gate', 'decision', 'human_task', 'review', 'payer', 'device', 'budget', 'approval', 'plan', 'question'] as const;
export type TaskWaitingKind = (typeof TASK_WAITING_KINDS)[number];

export interface TaskWaitingItem {
  key: string;
  kind: TaskWaitingKind | null;
  title: string | null;
  mine: boolean;
  since: IsoDate;
  workflowRunId: Id | null;
  nodeId: string | null;
  agentRunId: Id | null;
}

export interface TaskCost {
  costUsd: number;
  partial: boolean;
  countedRuns: number;
  hiddenRuns: number;
}

export interface TaskProgress {
  run: { id: Id; workflowName: string; status: WorkflowRunStatus; readable: boolean };
  stages: TaskStageView[];
  current: TaskCurrentStage | null;
  waiting: TaskWaitingItem[];
  cost: TaskCost | null;
}

export interface TaskProgressResponse {
  progress: TaskProgress | null;
}

export interface ProjectTaskStagesResponse {
  stages: Record<Id, TaskCurrentStage>;
  allStages?: Record<Id, TaskStageView[]>;
}

const stageState = tolerantEnum(TASK_STAGE_STATES, 'todo');

const stageViewsSchema = knownKindArray(z.object({ stage: z.enum(TASK_STAGES), state: stageState }), 'stage', TASK_STAGES);

const currentStageSchema = conforms<TaskCurrentStage>()(z.object({ stage: tolerantEnum(TASK_STAGES, null).nullable(), state: stageState }));

const waitingItemSchema = conforms<TaskWaitingItem>()(
  z.object({
    key: z.string(),
    kind: tolerantEnum(TASK_WAITING_KINDS, null).nullable(),
    title: z.string().nullable(),
    mine: z.boolean(),
    since: isoDateSchema,
    workflowRunId: idSchema.nullable(),
    nodeId: z.string().nullable(),
    agentRunId: idSchema.nullable(),
  }),
);

export const taskProgressResponseSchema = conforms<TaskProgressResponse>()(
  z.object({
    progress: z
      .object({
        run: z.object({ id: idSchema, workflowName: z.string(), status: tolerantEnum(['pending', 'running', 'blocked', 'succeeded', 'failed', 'cancelled'], 'pending'), readable: z.boolean() }),
        stages: stageViewsSchema,
        current: currentStageSchema.nullable(),
        waiting: z.array(waitingItemSchema),
        cost: z.object({ costUsd: z.number(), partial: z.boolean(), countedRuns: z.number().int(), hiddenRuns: z.number().int() }).nullable(),
      })
      .nullable(),
  }),
);

export const projectTaskStagesResponseSchema = conforms<ProjectTaskStagesResponse>()(
  z.object({ stages: z.record(z.string(), currentStageSchema), allStages: droppable(z.record(z.string(), stageViewsSchema)) }),
);
