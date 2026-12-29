import type { PreviewFeatureState } from '@hive/contracts';

const MODULE_OF_FEATURE: Readonly<Record<string, string>> = {
  'channel-canvas': 'canvas',
  herdr: 'workspace-tools',
  orca: 'workspace-tools',
  rex: 'workspace-tools',
};

const PREVIEW_MODULES: ReadonlySet<string> = new Set(Object.values(MODULE_OF_FEATURE));

export const isPreviewModule = (moduleId: string): boolean => PREVIEW_MODULES.has(moduleId);

export const moduleSwitchTab = (moduleId: string): 'experimental' | 'modules' => (isPreviewModule(moduleId) ? 'experimental' : 'modules');

export interface PreviewGroup {
  moduleId: string | null;
  features: PreviewFeatureState[];
}

export function previewGroups(features: readonly PreviewFeatureState[]): PreviewGroup[] {
  const groups: PreviewGroup[] = [];
  for (const feature of features) {
    const moduleId = MODULE_OF_FEATURE[feature.id] ?? null;
    const known = moduleId ? groups.find((g) => g.moduleId === moduleId) : undefined;
    if (known) known.features.push(feature);
    else groups.push({ moduleId, features: [feature] });
  }
  return groups.sort((a, b) => a.features.length - b.features.length);
}
