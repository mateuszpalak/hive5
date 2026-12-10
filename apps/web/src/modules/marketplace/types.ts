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
