import type { CatalogItemDetail } from '@hive/contracts';
import type { DocSummary } from './types';
import type { SaveDocInput } from './api';

/**
 * PLQ-634: a marketplace rule added to one project is a project-scope copy (a guideline document of
 * that project). Two tags remember where it came from, so the picker can tell it is already there.
 */
const SOURCE_TAG = 'marketplace';
const slugTag = (slug: string) => `${SOURCE_TAG}:${slug.toLowerCase()}`;

/** slugs of the marketplace rules this project already has a copy of */
export function copiedSlugs(projectRules: readonly Pick<DocSummary, 'tags'>[]): Set<string> {
  const out = new Set<string>();
  for (const doc of projectRules) for (const tag of doc.tags) if (tag.startsWith(`${SOURCE_TAG}:`)) out.add(tag.slice(SOURCE_TAG.length + 1));
  return out;
}

/** the new project rule: the guideline's text, its name and tags, and where it came from */
export function projectRuleFromCatalog(item: Pick<CatalogItemDetail, 'slug' | 'name' | 'version' | 'tags' | 'content'>, projectId: string): SaveDocInput {
  return {
    scope: { kind: 'project', projectId },
    type: 'guideline',
    title: item.name.trim() || item.slug,
    body: item.content ?? '',
    tags: [...item.tags, SOURCE_TAG, slugTag(item.slug)],
    links: [],
    message: `Marketplace: ${item.slug}@${item.version}`,
  };
}
