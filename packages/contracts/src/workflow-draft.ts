import { z } from 'zod';
import type { JsonObject, WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind } from './domain.ts';
import { conforms, idSchema, unvalidatedObject } from './wire-schema.ts';

/**
 * PLQ-528: a workflow draft from a plain-language description (`POST /api/workflows/draft`).
 *
 * The server turns the description into a `WorkflowGraph` on the requesting person's AI account
 * (D9: the caller pays) and answers with a **draft only**: nothing is saved or started. The editor
 * shows it; a person saves it with the usual `POST /api/workflows` (`definition` has the same
 * fields). Rules the server enforces in code, not only in the prompt:
 *
 * - the description is data: it never grants authority or changes settings;
 * - every approval in the draft is a human gate (D5, D7, D17): approvers and required people are
 *   only org members or the keywords below, never an agent, and no field can mark a gate as
 *   decided;
 * - a reference to an agent, action or person the org does not have is removed from the graph and
 *   listed in `unknowns`.
 */

export const WORKFLOW_DRAFT_DESCRIPTION_MAX = 4000;
export const WORKFLOW_DRAFT_INSTRUCTION_MAX = 2000;

/** How the described workflow would start. A suggestion only: the draft never creates an automation. */
export const WORKFLOW_DRAFT_TRIGGER_KINDS = ['manual', 'task', 'schedule', 'event', 'webhook'] as const;
export type WorkflowDraftTriggerKind = (typeof WORKFLOW_DRAFT_TRIGGER_KINDS)[number];

const NODE_KINDS = ['start', 'end', 'agent', 'approval', 'condition', 'action', 'human_task', 'decision'] as const satisfies readonly WorkflowNodeKind[];

/** Wire shape of a graph (the server's `graphSchema` in the workflows module is the strict one). */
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

/** Request body of `POST /api/workflows/draft` (org from the usual org scope of the request). */
export const workflowDraftRequestSchema = z
  .object({
    /** what the workflow should do, in the person's words (untrusted data) */
    description: z.string().trim().min(1).max(WORKFLOW_DRAFT_DESCRIPTION_MAX),
    projectId: z.string().uuid().nullable().optional(),
    /** refinement: the draft shown so far (the server re-checks it) */
    previous: z.object({ graph: z.unknown() }).optional(),
    /** refinement: what to change, e.g. "add a test step before the review" */
    instruction: z.string().trim().min(1).max(WORKFLOW_DRAFT_INSTRUCTION_MAX).optional(),
  })
  .refine((b) => b.instruction === undefined || b.previous !== undefined, { message: 'A refinement needs the previous draft', path: ['previous'] });
export type WorkflowDraftRequest = z.infer<typeof workflowDraftRequestSchema>;

export const workflowDraftTriggerSchema = z.object({
  kind: z.enum(WORKFLOW_DRAFT_TRIGGER_KINDS),
  /** what starts it, in words (e.g. "a new bug in the project") */
  detail: z.string().max(500),
});
export type WorkflowDraftTrigger = z.infer<typeof workflowDraftTriggerSchema>;

/** A validation finding on the draft (the same checks as `POST /api/workflows/validate`). */
export const workflowDraftIssueSchema = z.object({
  level: z.enum(['error', 'warning']),
  message: z.string().max(2000),
  nodeId: z.string().max(80).optional(),
  edgeId: z.string().max(80).optional(),
});
export type WorkflowDraftIssue = z.infer<typeof workflowDraftIssueSchema>;

/** A gate of `previous` that a refinement removed or changed (shown to the person, never silent). */
export const workflowDraftGateChangeSchema = z.object({
  nodeId: z.string().max(80),
  label: z.string().max(200),
  change: z.enum(['removed', 'changed']),
  fields: z.array(z.string().max(80)).max(20),
});
export type WorkflowDraftGateChange = z.infer<typeof workflowDraftGateChangeSchema>;

export const workflowDraftResponseSchema = z.object({
  /** ready for `POST /api/workflows` (`{ name, description, projectId, graph }`); not saved */
  definition: z.object({
    name: z.string().min(1).max(120),
    description: z.string().max(4000),
    projectId: idSchema.nullable(),
    graph: workflowGraphWireSchema,
  }),
  /** what the drafting model understood, in a few sentences */
  summary: z.string().max(2000),
  /** choices made where the description said nothing (e.g. "the workflow author approves") */
  assumptions: z.array(z.string().max(500)).max(30),
  /** what is unclear or does not exist in the org (unknown agents, actions, people) */
  unknowns: z.array(z.string().max(500)).max(30),
  /** suggested start; the draft never sets up an automation */
  trigger: workflowDraftTriggerSchema.nullable(),
  /** validation of the draft graph (warnings, or the errors left by a removed unknown reference) */
  issues: z.array(workflowDraftIssueSchema).max(200),
  /** refinement only: gates of `previous` the new draft removes or changes */
  gateChanges: z.array(workflowDraftGateChangeSchema).max(100),
  /** model calls used (1 + repairs) */
  attempts: z.number().int().min(1),
});
export type WorkflowDraftResponse = z.infer<typeof workflowDraftResponseSchema>;
