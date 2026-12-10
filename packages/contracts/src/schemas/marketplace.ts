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

const changelogSchema = z.array(unvalidatedObject<ChangelogEntry>());

export const catalogItemDetailSchema = conforms<CatalogItemDetail>()(
  z.looseObject({
    ...catalogItemShape,
    version: z.string().max(80),
    manifest: unvalidatedObject<CatalogManifestView>(),
    sha256: z.string().max(200),
    entry: z.string().max(1000).nullable(),
    content: z.string().nullable(),
    files: z.array(z.looseObject({ path: z.string().max(1000), size: z.number(), content: z.string().nullable() })),
    dependencies: z.array(unvalidatedObject<DependencyView>()),
    dependents: z.array(unvalidatedObject<CatalogItemDetail['dependents'][number]>()),
    changelog: changelogSchema,
    changelogSinceInstalled: changelogSchema,
    orgItemId: idSchema.nullable(),
  }),
);

export interface CatalogItemDetailResponse {
  item: CatalogItemDetail;
}
export const catalogItemDetailResponseSchema = conforms<CatalogItemDetailResponse>()(z.looseObject({ item: catalogItemDetailSchema }));

export interface OrgItemVersionRef {
  id: string;
  version: string;
}
const orgItemVersionRefSchema = conforms<OrgItemVersionRef>()(z.looseObject({ id: idSchema, version: z.string().max(80) }));

export interface OrgItemRef {
  kind: string;
  slug: string;
  latestPublished: string | null;
  draft: OrgItemVersionRef | null;
}
export interface OrgItemRefsResponse {
  items: OrgItemRef[];
}
export const orgItemRefsResponseSchema = conforms<OrgItemRefsResponse>()(
  z.looseObject({
    items: z.array(z.looseObject({ kind: z.string().max(80), slug: z.string().max(200), latestPublished: z.string().max(80).nullable(), draft: orgItemVersionRefSchema.nullable() })),
  }),
);

export interface OrgItemVersionRefResponse {
  item: OrgItemVersionRef;
}
export const orgItemVersionRefResponseSchema = conforms<OrgItemVersionRefResponse>()(z.looseObject({ item: orgItemVersionRefSchema }));
