import { z } from 'zod';
import { MARKETPLACE_KINDS } from '../marketplace.ts';
import type { CatalogItemView, InstallationView } from '../marketplace-catalog.ts';
import { conforms, knownKindArray, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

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
