import { z } from 'zod';
import { MARKETPLACE_KINDS, type Id } from './domain.ts';
import { itemPathSchema } from './item-path.ts';

export const CHANNEL_TEMPLATE_KIND = 'channel-template' as const;
export type ChannelTemplateKind = typeof CHANNEL_TEMPLATE_KIND;

export const MARKETPLACE_KINDS_V3 = MARKETPLACE_KINDS;
export type MarketplaceKindV3 = (typeof MARKETPLACE_KINDS_V3)[number];

export function catalogDirOfKind(kind: MarketplaceKindV3): string {
  return `${kind}s`;
}

export type ChannelTemplateType = 'incident' | 'feature' | 'sprint' | 'project' | 'custom';
export const CHANNEL_TEMPLATE_TYPES = ['incident', 'feature', 'sprint', 'project', 'custom'] as const satisfies readonly ChannelTemplateType[];

export const CHANNEL_TEMPLATE_TYPE_LABELS: Record<ChannelTemplateType, string> = {
  incident: 'Incident',
  feature: 'New feature',
  sprint: 'Sprint',
  project: 'Project',
  custom: 'Custom',
};

export const BUILTIN_CHANNEL_TEMPLATES = ['incident', 'feature', 'sprint', 'project-home'] as const;

const varKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'variable: letters, digits and _');
const slugRef = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

export const channelTemplateVariableSchema = z.object({
  key: varKey,
  label: z.string().min(1).max(120),
  required: z.boolean().default(false),
  default: z.string().max(500).optional(),
  help: z.string().max(500).optional(),
  type: z.enum(['text', 'date']).optional(),
});
export type ChannelTemplateVariable = z.infer<typeof channelTemplateVariableSchema>;

export const channelTemplateSpecSchema = z.object({
  type: z.enum(CHANNEL_TEMPLATE_TYPES).default('custom'),
  visibility: z.enum(['public', 'private']).default('public'),
  namePattern: z.string().min(1).max(120),
  topic: z.string().max(500).default(''),
  variables: z.array(channelTemplateVariableSchema).max(30).default([]),
  canvas: z
    .object({
      title: z.string().max(200).default(''),
      body: z
        .string()
        .max(256 * 1024)
        .optional(),
      entry: itemPathSchema.optional(),
    })
    .nullable()
    .default(null),
  agents: z.array(slugRef).max(20).default([]),
  workflows: z.array(slugRef).max(20).default([]),
  automations: z.array(slugRef).max(20).default([]),
  ttlDays: z.number().int().min(1).max(365).nullable().default(null),
});
export type ChannelTemplateSpec = z.infer<typeof channelTemplateSpecSchema>;
export type ChannelTemplateSpecInput = z.input<typeof channelTemplateSpecSchema>;

export const createChannelFromTemplateBodySchema = z.object({
  slug: slugRef,
  version: z.string().optional(),
  projectId: z.string().uuid().nullable().default(null),
  variables: z.record(varKey, z.string().max(500)).default({}),
  name: z.string().trim().min(1).max(80).optional(),
  timeZone: z.string().max(64).optional(),
});
export type CreateChannelFromTemplateBody = z.input<typeof createChannelFromTemplateBodySchema>;

export interface ChannelPin {
  id: Id;
  channelId: Id;
  kind: 'workflow' | 'automation';
  slug: string;
  refId: Id | null;
  label: string;
  position: number;
}
