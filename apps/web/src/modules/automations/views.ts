import { useMemo } from 'react';
import { useSession, type NavView } from '@/shell';
import { useAutomations } from './api';
import type { AutomationDef } from './types';
import { automationsMessages } from './messages';

export type AutomationsFilter = 'all' | 'enabled' | 'failing';

export interface AutomationsSearch {
  filter?: Exclude<AutomationsFilter, 'all'>;
  selected?: string;
}

export function validateAutomationsSearch(search: Record<string, unknown>): AutomationsSearch {
  const filter = search['filter'];
  const selected = search['selected'];
  return {
    ...(filter === 'enabled' || filter === 'failing' ? { filter } : {}),
    ...(typeof selected === 'string' && selected ? { selected } : {}),
  };
}

export function matchesFilter(a: Pick<AutomationDef, 'enabled' | 'lastStatus'>, filter: AutomationsFilter): boolean {
  if (filter === 'enabled') return a.enabled;
  if (filter === 'failing') return a.lastStatus === 'failed';
  return true;
}

export function automationCounts(list: readonly Pick<AutomationDef, 'enabled' | 'lastStatus'>[]): Record<AutomationsFilter, number> {
  return {
    all: list.length,
    enabled: list.filter((a) => matchesFilter(a, 'enabled')).length,
    failing: list.filter((a) => matchesFilter(a, 'failing')).length,
  };
}

export function automationsViews(counts?: Record<AutomationsFilter, number>): NavView[] {
  const { t } = automationsMessages;
  const count = (id: AutomationsFilter) => (counts ? { count: counts[id] } : {});
  return [
    { id: 'all', label: t('all'), to: '/automations', ...count('all') },
    { id: 'enabled', label: t('on2'), to: '/automations', search: { filter: 'enabled' }, ...count('enabled') },
    { id: 'failing', label: t('failing', { value: '' }), to: '/automations', search: { filter: 'failing' }, ...count('failing') },
  ];
}

export function useAutomationsViews(): NavView[] {
  const automations = useAutomations();
  const { project } = useSession();
  const projectId = project?.id ?? null;
  const list = automations.data;
  return useMemo(() => {
    if (!list) return automationsViews();
    const inScope = projectId ? list.filter((a) => !a.projectId || a.projectId === projectId) : list;
    return automationsViews(automationCounts(inScope));
  }, [list, projectId]);
}
