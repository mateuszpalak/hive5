export type {
  CatalogItemDetail,
  CatalogItemView,
  CatalogKind,
  ChangelogEntry,
  DependencyView,
  InstallationView,
  InstallResult,
  OrgItemEditable,
  OrgItemKind,
  OrgItemSummary,
  PlanAction,
  PlanStepView,
} from '@hive/contracts';

export type { MarketplaceSettingsFieldView as SettingsFieldView, MarketplaceInstallationSettings as InstallationSettings } from '@hive/contracts';

export interface OrgItemInput {
  name: string;
  description: string;
  category: string;
  tags: string[];
  icon: string | null;
  content: string;
  guideline?: { appliesTo: string[] };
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
