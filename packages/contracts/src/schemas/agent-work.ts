import { z } from 'zod';
import { runPayerSchema } from '../api-responses.ts';
import type { RunPayer } from '../payer.ts';
import type { Id, IsoDate } from '../primitives.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from '../wire-schema.ts';

export const AGENT_WORK_STATES = ['waiting', 'working', 'stuck'] as const;
export type AgentWorkState = (typeof AGENT_WORK_STATES)[number];

export const AGENT_WORK_REASONS = ['approval', 'plan', 'question', 'queued', 'no_device', 'limit', 'restart', 'flow_budget', 'no_account', 'failed'] as const;
export type AgentWorkReason = (typeof AGENT_WORK_REASONS)[number];

export const AGENT_WORK_SOURCES = ['direct', 'chat', 'task', 'workflow', 'automation'] as const;
export type AgentWorkSource = (typeof AGENT_WORK_SOURCES)[number];

export interface AgentWorkItem {
  runId: Id;
  agentId: Id;
  state: AgentWorkState;
  reason: AgentWorkReason | null;
  source: AgentWorkSource;
  title: string | null;
  waitsForMe: boolean;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  resumeAt: IsoDate | null;
  payer: RunPayer;
}

export interface AgentWorkResponse {
  work: AgentWorkItem[];
}

const nullableDate = isoDateSchema.nullable();

export const agentWorkResponseSchema = conforms<AgentWorkResponse>()(
  z.looseObject({
    work: z.array(
      z.looseObject({
        runId: idSchema,
        agentId: idSchema,
        state: tolerantEnum(AGENT_WORK_STATES, 'working'),
        reason: tolerantEnum(AGENT_WORK_REASONS, null).nullable(),
        source: tolerantEnum(AGENT_WORK_SOURCES, 'direct'),
        title: z.string().max(500).nullable(),
        waitsForMe: z.boolean(),
        startedAt: isoDateSchema,
        finishedAt: nullableDate,
        resumeAt: nullableDate,
        payer: runPayerSchema,
      }),
    ),
  }),
);
