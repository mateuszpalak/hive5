import type { CatalogKind, InstallationView, IsoDate } from '@hive/contracts';

export type { CatalogItemDetail, CatalogItemView, CatalogKind, ChangelogEntry, DependencyView, InstallationView } from '@hive/contracts';

export type PlanAction = 'install' | 'update' | 'keep';

export interface PlanStepView {
  kind: CatalogKind;
  slug: string;
  name: string;
  version: string;
  action: PlanAction;
  fromVersion: string | null;
  requiredBy: { kind: CatalogKind; slug: string } | null;
}

export interface InstallResult {
  installation: InstallationView;
  steps: PlanStepView[];
}

export interface SettingsFieldView {
  key: string;
  label: string;
  type: 'string' | 'secret' | 'number' | 'boolean' | 'select' | 'url' | 'project' | 'channel';
  required: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
}

export interface InstallationSettings {
  fields: SettingsFieldView[];
  settings: Record<string, unknown>;
  secretsSet: string[];
  webhookUrl: string;
}

export type OrgItemKind = 'agent' | 'skill' | 'workflow' | 'automation' | 'guideline' | 'channel-template';

export interface OrgItemSummary {
  kind: OrgItemKind;
  slug: string;
  name: string;
  description: string;
  icon: string | null;
  latestPublished: string | null;
  draft: { id: string; version: string; updatedAt: IsoDate } | null;
  versions: { id: string; version: string; status: 'draft' | 'published'; publishedAt: IsoDate | null }[];
  createdBy: string | null;
  installedVersion: string | null;
}

export interface OrgItemEditable {
  id: string;
  orgId: string;
  kind: OrgItemKind;
  slug: string;
  version: string;
  status: 'draft' | 'published';
  name: string;
  description: string;
  manifest: Record<string, unknown>;
  files: Record<string, string>;
  sha256: string;
  createdBy: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  publishedAt: IsoDate | null;
  entry: string;
  content: string;
  category: string;
  tags: string[];
  icon: string | null;
}

export interface OrgItemInput {
  name: string;
  description: string;
  category: string;
  tags: string[];
  icon: string | null;
  content: string;
  guideline?: { appliesTo: string[] };
  /** channel-template: the spec (the starting canvas is `content`, CANVAS.md) */
  channelTemplate?: {
    type: 'incident' | 'feature' | 'sprint' | 'project' | 'custom';
    visibility: 'public' | 'private';
    namePattern: string;
    topic: string;
    variables: { key: string; label: string; required: boolean; default?: string }[];
    agents: string[];
    workflows: string[];
    automations: string[];
    ttlDays: number | null;
    canvasTitle: string;
  };
}

// Events added by the marketplace server module (apps/server/src/modules/marketplace/types.ts).
