import { z } from 'zod';
import { MARKETPLACE_KINDS } from '../marketplace.ts';
import type { CatalogItemDetail, CatalogManifestView, ChangelogEntry, DependencyView, InstallationView } from '../marketplace-catalog.ts';
import { conforms, idSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

export interface CatalogItemResponse {
  item: CatalogItemDetail;
}

const kindSchema = tolerantEnum(MARKETPLACE_KINDS, 'agent');

export const catalogItemDetailSchema = conforms<CatalogItemDetail>()(
  z.looseObject({
    kind: kindSchema,
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    author: z.string(),
    icon: z.string().nullable(),
    category: z.string(),
    tags: z.array(z.string()),
    latestVersion: z.string(),
    versions: z.array(z.string()),
    source: tolerantEnum(['builtin', 'org'], 'org'),
    installed: unvalidatedObject<InstallationView>().nullable(),
    updateAvailable: z.boolean(),
    installable: z.boolean(),
    codeAvailable: z.boolean().nullable(),
    version: z.string(),
    manifest: unvalidatedObject<CatalogManifestView>(),
    sha256: z.string(),
    entry: z.string().nullable(),
    content: z.string().nullable(),
    files: z.array(z.looseObject({ path: z.string(), size: z.number(), content: z.string().nullable() })),
    dependencies: z.array(unvalidatedObject<DependencyView>()),
    dependents: z.array(z.looseObject({ kind: kindSchema, slug: z.string(), version: z.string() })),
    changelog: z.array(unvalidatedObject<ChangelogEntry>()),
    changelogSinceInstalled: z.array(unvalidatedObject<ChangelogEntry>()),
    orgItemId: idSchema.nullable(),
  }),
);

export const catalogItemResponseSchema = conforms<CatalogItemResponse>()(z.looseObject({ item: catalogItemDetailSchema }));
