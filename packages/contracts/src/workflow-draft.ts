import { z } from 'zod';
import type { JsonObject } from './primitives.ts';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind } from './workflows.ts';
import { conforms, idSchema, unvalidatedObject } from './wire-schema.ts';

export const WORKFLOW_DRAFT_DESCRIPTION_MAX = 4000;
export const WORKFLOW_DRAFT_INSTRUCTION_MAX = 2000;

export const WORKFLOW_DRAFT_TRIGGER_KINDS = ['manual', 'task', 'schedule', 'event', 'webhook'] as const;
export type WorkflowDraftTriggerKind = (typeof WORKFLOW_DRAFT_TRIGGER_KINDS)[number];

const NODE_KINDS = ['start', 'end', 'agent', 'approval', 'condition', 'action', 'human_task', 'decision'] as const satisfies readonly WorkflowNodeKind[];

export const workflowGraphWireSchema = conforms<WorkflowGraph>()(
  z.object({
    nodes: z
      .array(
        conforms<WorkflowNode>()(
          z.object({
            id: z.string().min(1).max(80),
            kind: z.enum(NODE_KINDS),
            label: z.string().max(200),
            position: z.object({ x: z.number(), y: z.number() }),
            config: unvalidatedObject<JsonObject>(),
          }),
        ),
      )
      .max(300),
    edges: z
      .array(
        conforms<WorkflowEdge>()(
          z.object({
            id: z.string().min(1).max(80),
            source: z.string().min(1).max(80),
            target: z.string().min(1).max(80),
            condition: z.string().max(2000).optional(),
            label: z.string().max(200).optional(),
          }),
        ),
      )
      .max(1000),
  }),
);

export const workflowDraftRequestSchema = z
  .object({
    description: z.string().trim().min(1).max(WORKFLOW_DRAFT_DESCRIPTION_MAX),
    projectId: z.string().uuid().nullable().optional(),
    previous: z.object({ graph: z.unknown() }).optional(),
    instruction: z.string().trim().min(1).max(WORKFLOW_DRAFT_INSTRUCTION_MAX).optional(),
  })
  .refine((b) => b.instruction === undefined || b.previous !== undefined, { message: 'A refinement needs the previous draft', path: ['previous'] });
export type WorkflowDraftRequest = z.infer<typeof workflowDraftRequestSchema>;

export const workflowDraftTriggerSchema = z.object({
  kind: z.enum(WORKFLOW_DRAFT_TRIGGER_KINDS),
  detail: z.string().max(500),
});
export type WorkflowDraftTrigger = z.infer<typeof workflowDraftTriggerSchema>;

export const workflowDraftIssueSchema = z.object({
  level: z.enum(['error', 'warning']),
  message: z.string().max(2000),
  nodeId: z.string().max(80).optional(),
  edgeId: z.string().max(80).optional(),
});
export type WorkflowDraftIssue = z.infer<typeof workflowDraftIssueSchema>;

export const workflowDraftGateChangeSchema = z.object({
  nodeId: z.string().max(80),
  label: z.string().max(200),
  change: z.enum(['removed', 'changed']),
  fields: z.array(z.string().max(80)).max(20),
});
export type WorkflowDraftGateChange = z.infer<typeof workflowDraftGateChangeSchema>;

export const workflowDraftResponseSchema = z.object({
  definition: z.object({
    name: z.string().min(1).max(120),
    description: z.string().max(4000),
    projectId: idSchema.nullable(),
    graph: workflowGraphWireSchema,
  }),
  summary: z.string().max(2000),
  assumptions: z.array(z.string().max(500)).max(30),
  unknowns: z.array(z.string().max(500)).max(30),
  trigger: workflowDraftTriggerSchema.nullable(),
  issues: z.array(workflowDraftIssueSchema).max(200),
  gateChanges: z.array(workflowDraftGateChangeSchema).max(100),
  attempts: z.number().int().min(1),
});
export type WorkflowDraftResponse = z.infer<typeof workflowDraftResponseSchema>;
