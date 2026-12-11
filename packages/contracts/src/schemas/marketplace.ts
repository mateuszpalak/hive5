import { z } from 'zod';
import { MARKETPLACE_KINDS } from '../marketplace.ts';
import type { CatalogItemDetail, CatalogItemView, CatalogManifestView, ChangelogEntry, DependencyView, InstallationView } from '../marketplace-catalog.ts';
import { conforms, idSchema, knownKindArray, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

const kindSchema = z.enum(MARKETPLACE_KINDS);
const sourceSchema = tolerantEnum(['builtin', 'org'], 'builtin');

const catalogItemShape = {
  kind: kindSchema,
  slug: z.string().max(200),
  name: z.string().max(500),
  description: z.string(),
  author: z.string().max(500),
  icon: z.string().max(4000).nullable(),
  category: z.string().max(200),
  tags: z.array(z.string().max(200)),
  latestVersion: z.string().max(80),
  versions: z.array(z.string().max(80)),
  source: sourceSchema,
  installed: unvalidatedObject<InstallationView>().nullable(),
  updateAvailable: z.boolean(),
  installable: z.boolean(),
  codeAvailable: z.boolean().nullable(),
};

export const catalogItemViewSchema = conforms<CatalogItemView>()(z.looseObject(catalogItemShape));

export interface CatalogItemsResponse {
  items: CatalogItemView[];
}
export const catalogItemsResponseSchema = conforms<CatalogItemsResponse>()(z.looseObject({ items: knownKindArray(catalogItemViewSchema, 'kind', MARKETPLACE_KINDS) }));

export interface CatalogItemResponse {
  item: CatalogItemDetail;
}

const detailKindSchema = tolerantEnum(MARKETPLACE_KINDS, 'agent');

const catalogItemDetailSchema = conforms<CatalogItemDetail>()(
  z.looseObject({
    ...catalogItemShape,
    kind: detailKindSchema,
    version: z.string(),
    manifest: unvalidatedObject<CatalogManifestView>(),
    sha256: z.string(),
    entry: z.string().nullable(),
    content: z.string().nullable(),
    files: z.array(z.looseObject({ path: z.string(), size: z.number(), content: z.string().nullable() })),
    dependencies: z.array(unvalidatedObject<DependencyView>()),
    dependents: z.array(z.looseObject({ kind: detailKindSchema, slug: z.string(), version: z.string() })),
    changelog: z.array(unvalidatedObject<ChangelogEntry>()),
    changelogSinceInstalled: z.array(unvalidatedObject<ChangelogEntry>()),
    orgItemId: idSchema.nullable(),
  }),
);

export const catalogItemResponseSchema = conforms<CatalogItemResponse>()(z.looseObject({ item: catalogItemDetailSchema }));
