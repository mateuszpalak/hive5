import { z } from 'zod';
import { MARKETPLACE_KINDS } from '../marketplace.ts';
import type { JsonObject } from '../primitives.ts';
import {
  ORG_ITEM_KINDS,
  type CatalogKind,
  type InstallationView,
  type InstallResult,
  type OrgItemEditable,
  type OrgItemSummary,
  type PlanStepView,
  type UninstallResult,
} from '../marketplace-catalog.ts';
import { conforms, idSchema, isoDateSchema, knownKindArray, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

export type MarketplaceSettingsFieldType = 'string' | 'secret' | 'number' | 'boolean' | 'select' | 'url' | 'project' | 'channel';

export interface MarketplaceSettingsFieldView {
  key: string;
  label: string;
  type: MarketplaceSettingsFieldType;
  required: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
}

export interface MarketplaceInstallationSettings {
  fields: MarketplaceSettingsFieldView[];
  settings: Record<string, unknown>;
  secretsSet: string[];
  webhookUrl: string;
}

const text = z.string();
const version = z.string().max(80);
const slug = z.string().max(200);
const nullableDate = isoDateSchema.nullable();
const kind = z.enum(MARKETPLACE_KINDS) satisfies z.ZodType<CatalogKind>;
const orgItemKind = z.enum(ORG_ITEM_KINDS);
const source = tolerantEnum(['builtin', 'org'], 'builtin');
const orgItemStatus = tolerantEnum(['draft', 'published'], 'draft');

export const marketplaceInstallationSchema = conforms<InstallationView>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    kind,
    slug,
    version,
    enabled: z.boolean(),
    settings: unvalidatedObject<JsonObject>(),
    installedBy: z.string().max(200),
    installedAt: isoDateSchema,
    updatedAt: isoDateSchema,
    source,
    sha256: z.string().max(200),
    explicit: z.boolean(),
    secretsSet: z.array(text),
    name: text,
    icon: z.string().max(4000).nullable(),
    latestVersion: version.nullable(),
    updateAvailable: z.boolean(),
  }),
);

const installations = knownKindArray(marketplaceInstallationSchema, 'kind', MARKETPLACE_KINDS);

export const marketplaceInstallationsResponseSchema = conforms<{ installations: InstallationView[] }>()(z.looseObject({ installations }));

export const marketplaceUpdatesResponseSchema = conforms<{ updates: InstallationView[] }>()(z.looseObject({ updates: installations }));

const itemRef = z.looseObject({ kind, slug });

const planStepSchema = conforms<PlanStepView>()(
  z.looseObject({
    kind,
    slug,
    name: text,
    version,
    action: tolerantEnum(['install', 'update', 'keep'], 'keep'),
    fromVersion: version.nullable(),
    requiredBy: itemRef.nullable(),
  }),
);

export const marketplacePlanResponseSchema = conforms<{ steps: PlanStepView[] }>()(z.looseObject({ steps: z.array(planStepSchema) }));

export const marketplaceInstallResultSchema = conforms<InstallResult>()(z.looseObject({ installation: marketplaceInstallationSchema, steps: z.array(planStepSchema) }));

export const marketplaceUninstallResultSchema = conforms<UninstallResult>()(z.looseObject({ removed: z.array(z.looseObject({ kind, slug, version })) }));

const settingsFieldSchema = conforms<MarketplaceSettingsFieldView>()(
  z.looseObject({
    key: text,
    label: text,
    type: tolerantEnum(['string', 'secret', 'number', 'boolean', 'select', 'url', 'project', 'channel'], 'string'),
    required: z.boolean(),
    help: text.optional(),
    placeholder: text.optional(),
    options: z.array(z.looseObject({ value: text, label: text })).optional(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  }),
);

export const marketplaceInstallationSettingsSchema = conforms<MarketplaceInstallationSettings>()(
  z.looseObject({ fields: z.array(settingsFieldSchema), settings: z.record(z.string(), z.unknown()), secretsSet: z.array(text), webhookUrl: text }),
);

const orgItemSummarySchema = conforms<OrgItemSummary>()(
  z.looseObject({
    kind: orgItemKind,
    slug,
    name: text,
    description: text,
    icon: z.string().max(4000).nullable(),
    latestPublished: version.nullable(),
    draft: z.looseObject({ id: idSchema, version, updatedAt: isoDateSchema }).nullable(),
    versions: z.array(z.looseObject({ id: idSchema, version, status: orgItemStatus, publishedAt: nullableDate })),
    createdBy: idSchema.nullable(),
    installedVersion: version.nullable(),
  }),
);

export const marketplaceOrgItemsResponseSchema = conforms<{ items: OrgItemSummary[] }>()(z.looseObject({ items: knownKindArray(orgItemSummarySchema, 'kind', ORG_ITEM_KINDS) }));

const orgItemEditableSchema = conforms<OrgItemEditable>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    kind: orgItemKind,
    slug,
    version,
    status: orgItemStatus,
    name: text,
    description: text,
    manifest: unvalidatedObject<JsonObject>(),
    files: z.record(z.string(), z.string()),
    sha256: z.string().max(200),
    createdBy: idSchema.nullable(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    publishedAt: nullableDate,
    entry: text,
    content: text,
    category: text,
    tags: z.array(text),
    icon: z.string().max(4000).nullable(),
  }),
);

export const marketplaceOrgItemResponseSchema = conforms<{ item: OrgItemEditable }>()(z.looseObject({ item: orgItemEditableSchema }));
