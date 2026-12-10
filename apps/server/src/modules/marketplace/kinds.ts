import type { MarketplaceKindV3 } from '@hive/contracts';
import { MARKETPLACE_KINDS, MARKETPLACE_KINDS_V3 } from '@hive/contracts';
import type { CatalogManifest } from './channel-template.ts';

export { MARKETPLACE_KINDS };

export const CATALOG_KINDS = MARKETPLACE_KINDS_V3;
export type CatalogKind = MarketplaceKindV3;

export const KIND_DIRS: Record<CatalogKind, string> = {
  agent: 'agents',
  skill: 'skills',
  app: 'apps',
  workflow: 'workflows',
  automation: 'automations',
  guideline: 'guidelines',
  provider: 'providers',
  'channel-template': 'channel-templates',
};

export const ORG_ITEM_KINDS = ['agent', 'skill', 'workflow', 'automation', 'guideline', 'channel-template'] as const;
export type OrgItemKind = (typeof ORG_ITEM_KINDS)[number];

export function isOrgItemKind(kind: string): kind is OrgItemKind {
  return (ORG_ITEM_KINDS as readonly string[]).includes(kind);
}

export function isMarketplaceKind(kind: string): kind is CatalogKind {
  return (CATALOG_KINDS as readonly string[]).includes(kind);
}

export function isCodeKind(kind: CatalogKind): kind is 'app' | 'provider' {
  return kind === 'app' || kind === 'provider';
}

export function entryFile(manifest: CatalogManifest): string | null {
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
    case 'channel-template':
      return manifest.channelTemplate.canvas?.entry ?? null;
    case 'app':
    case 'provider':
      return 'README.md';
  }
}

export const KIND_LABEL: Record<CatalogKind, string> = {
  agent: 'agent',
  skill: 'skill',
  app: 'app',
  workflow: 'workflow',
  automation: 'automation',
  guideline: 'guidelines',
  provider: 'provider',
  'channel-template': 'channel template',
};

export function itemKey(kind: CatalogKind, slug: string): string {
  return `${kind}:${slug}`;
}
