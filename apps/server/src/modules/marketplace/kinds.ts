import type { MarketplaceKind } from '@hive/contracts';
import { MARKETPLACE_KINDS } from '@hive/contracts';
import type { Manifest } from '@hive/plugin-sdk';

export { MARKETPLACE_KINDS };

/** catalog/<dir>/<slug>/<version>/ — directory name per kind. `apps/` may also hold provider listings. */
export const KIND_DIRS: Record<MarketplaceKind, string> = {
  agent: 'agents',
  skill: 'skills',
  app: 'apps',
  workflow: 'workflows',
  automation: 'automations',
  guideline: 'guidelines',
  provider: 'providers',
};

/** Kinds users can create in their org marketplace. */
export const ORG_ITEM_KINDS = ['agent', 'skill', 'workflow', 'automation', 'guideline'] as const;
export type OrgItemKind = (typeof ORG_ITEM_KINDS)[number];

export function isOrgItemKind(kind: string): kind is OrgItemKind {
  return (ORG_ITEM_KINDS as readonly string[]).includes(kind);
}

export function isMarketplaceKind(kind: string): kind is MarketplaceKind {
  return (MARKETPLACE_KINDS as readonly string[]).includes(kind);
}

/** Code-backed kinds (loaded by the PluginRegistry from plugins/<slug>/<version>). */
export function isCodeKind(kind: MarketplaceKind): kind is 'app' | 'provider' {
  return kind === 'app' || kind === 'provider';
}

/** The main content file of an item (rendered as the description in the UI, edited by users). */
export function entryFile(manifest: Manifest): string | null {
  switch (manifest.kind) {
    case 'skill':
      return manifest.skill.entry;
    case 'guideline':
      return manifest.guideline.entry;
    case 'workflow':
      return manifest.workflow.entry;
    case 'automation':
      return manifest.automation.entry;
    case 'agent':
      return manifest.agent.instructionsFile ?? null;
    case 'app':
    case 'provider':
      return 'README.md';
  }
}

export const KIND_LABEL: Record<MarketplaceKind, string> = {
  agent: 'agent',
  skill: 'skill',
  app: 'aplikacja',
  workflow: 'workflow',
  automation: 'automatyzacja',
  guideline: 'zasady',
  provider: 'provider',
};

export function itemKey(kind: MarketplaceKind, slug: string): string {
  return `${kind}:${slug}`;
}
