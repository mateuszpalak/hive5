import type { NavView } from '@/shell';
import { automationsMessages } from './messages';

export type AutomationsFilter = 'all' | 'enabled' | 'failing';

export function validateAutomationsSearch(search: Record<string, unknown>): { filter?: Exclude<AutomationsFilter, 'all'> } {
  const filter = search['filter'];
  return filter === 'enabled' || filter === 'failing' ? { filter } : {};
}

export function automationsViews(): NavView[] {
  const { t } = automationsMessages;
  return [
    { id: 'all', label: t('all'), to: '/automations' },
    { id: 'enabled', label: t('on2'), to: '/automations', search: { filter: 'enabled' } },
    { id: 'failing', label: t('failing', { value: '' }), to: '/automations', search: { filter: 'failing' } },
  ];
}
