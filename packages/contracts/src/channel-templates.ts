import { z } from 'zod';
import { MARKETPLACE_KINDS, type Id } from './domain.ts';

/**
 * PLAN §15.1 p.10 — channel templates: a new marketplace item kind `channel-template`.
 *
 * Kept OUT of `MARKETPLACE_KINDS` until the marketplace module migrates its kind CHECK constraints
 * (migration 301+) — the marketplace workstream switches its kind lists to
 * `MARKETPLACE_KINDS_V3` together with that migration. Catalog layout:
 *   catalog/channel-templates/<slug>/<version>/manifest.json  (+ CANVAS.md when `canvas.entry`)
 */

export const CHANNEL_TEMPLATE_KIND = 'channel-template' as const;
export type ChannelTemplateKind = typeof CHANNEL_TEMPLATE_KIND;

export const MARKETPLACE_KINDS_V3 = [...MARKETPLACE_KINDS, CHANNEL_TEMPLATE_KIND] as const;
export type MarketplaceKindV3 = (typeof MARKETPLACE_KINDS_V3)[number];

/** Catalog directory of a kind (`agent` → `agents`, `channel-template` → `channel-templates`). */
export function catalogDirOfKind(kind: MarketplaceKindV3): string {
  return `${kind}s`;
}

/** What the channel is for (filters, icon, default TTL). */
export type ChannelTemplateType = 'incident' | 'feature' | 'sprint' | 'project' | 'custom';
export const CHANNEL_TEMPLATE_TYPES = ['incident', 'feature', 'sprint', 'project', 'custom'] as const satisfies readonly ChannelTemplateType[];

export const CHANNEL_TEMPLATE_TYPE_LABELS: Record<ChannelTemplateType, string> = {
  incident: 'Incydent',
  feature: 'Nowa funkcja',
  sprint: 'Sprint',
  project: 'Projekt',
  custom: 'Własny',
};

/** Built-in templates (catalog/channel-templates/<slug>) */
export const BUILTIN_CHANNEL_TEMPLATES = ['incident', 'feature', 'sprint', 'project-home'] as const;

const varKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'zmienna: litery, cyfry i _');
const slugRef = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

export const channelTemplateVariableSchema = z.object({
  key: varKey,
  label: z.string().min(1).max(120),
  required: z.boolean().default(false),
  default: z.string().max(500).optional(),
  help: z.string().max(500).optional(),
});
export type ChannelTemplateVariable = z.infer<typeof channelTemplateVariableSchema>;

/**
 * The `channelTemplate` section of a `channel-template` manifest. Built-in variables available in
 * every template: {{date}} (YYYY-MM-DD), {{project}}, {{creator}}, {{channel}}.
 */
export const channelTemplateSpecSchema = z.object({
  type: z.enum(CHANNEL_TEMPLATE_TYPES).default('custom'),
  visibility: z.enum(['public', 'private']).default('public'),
  /** channel name pattern, e.g. "inc-{{date}}-{{title}}" (slugified after rendering) */
  namePattern: z.string().min(1).max(120),
  topic: z.string().max(500).default(''),
  variables: z.array(channelTemplateVariableSchema).max(30).default([]),
  /** starting canvas: inline markdown or a file in the version dir; may use {{variables}} */
  canvas: z
    .object({
      title: z.string().max(200).default(''),
      body: z.string().max(256 * 1024).optional(),
      entry: z.string().optional(),
    })
    .nullable()
    .default(null),
  /** agent slugs added as channel members */
  agents: z.array(slugRef).max(20).default([]),
  /** workflow slugs pinned in the channel header */
  workflows: z.array(slugRef).max(20).default([]),
  /** automation slugs pinned (and offered to enable for this channel) */
  automations: z.array(slugRef).max(20).default([]),
  /** inactivity TTL; null = permanent channel */
  ttlDays: z.number().int().min(1).max(365).nullable().default(null),
});
export type ChannelTemplateSpec = z.infer<typeof channelTemplateSpecSchema>;
export type ChannelTemplateSpecInput = z.input<typeof channelTemplateSpecSchema>;

/** POST …/channels/from-template */
export const createChannelFromTemplateBodySchema = z.object({
  slug: slugRef,
  version: z.string().optional(),
  projectId: z.string().uuid().nullable().default(null),
  variables: z.record(varKey, z.string().max(500)).default({}),
  /** override the rendered name */
  name: z.string().trim().min(1).max(80).optional(),
});
export type CreateChannelFromTemplateBody = z.input<typeof createChannelFromTemplateBodySchema>;

/** Channel header pins created from a template. */
export interface ChannelPin {
  channelId: Id;
  kind: 'workflow' | 'automation';
  refId: Id;
  label: string;
}
