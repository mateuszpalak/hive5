import { z } from 'zod';

export const PROPOSABLE_ITEM_KINDS = ['agent', 'skill', 'guideline', 'workflow', 'automation'] as const;
export type ProposableItemKind = (typeof PROPOSABLE_ITEM_KINDS)[number];

export const ACTION_PROPOSAL_TTL_DAYS = 7;

export const proposedActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('install_item'),
    itemKind: z.enum(PROPOSABLE_ITEM_KINDS),
    slug: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
      .describe('the catalog slug of the item'),
  }),
  z.object({
    kind: z.literal('create_task'),
    projectId: z.uuid(),
    title: z.string().trim().min(1).max(300),
    description: z.string().max(10_000).default(''),
  }),
  z.object({
    kind: z.literal('create_channel'),
    name: z.string().trim().min(1).max(80),
    topic: z.string().max(250).default(''),
  }),
]);
export type ProposedAction = z.infer<typeof proposedActionSchema>;
export type ProposedActionKind = ProposedAction['kind'];

export const ACTION_PROPOSAL_STATUSES = ['pending', 'done', 'failed', 'dismissed', 'expired'] as const;
export type ActionProposalStatus = (typeof ACTION_PROPOSAL_STATUSES)[number];

export const actionProposalSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  channelId: z.string(),
  addressedTo: z.string(),
  action: proposedActionSchema,
  reason: z.string(),
  status: z.enum(ACTION_PROPOSAL_STATUSES),
  subjectName: z.string().nullable(),
  result: z.object({ label: z.string().nullable(), link: z.string().nullable(), error: z.string().nullable() }).nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  expiresAt: z.string(),
});
export type ActionProposal = z.infer<typeof actionProposalSchema>;

export const actionProposalResponseSchema = z.object({ proposal: actionProposalSchema });
export type ActionProposalResponse = z.infer<typeof actionProposalResponseSchema>;

export function actionProposalRef(metadata: Record<string, unknown>): string | null {
  const ref = metadata['actionProposal'];
  if (!ref || typeof ref !== 'object') return null;
  const id = (ref as { id?: unknown }).id;
  return typeof id === 'string' ? id : null;
}
