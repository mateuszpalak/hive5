export type AutomationsFilter = 'all' | 'enabled' | 'failing';

export function validateAutomationsSearch(search: Record<string, unknown>): { filter?: Exclude<AutomationsFilter, 'all'> } {
  const filter = search['filter'];
  return filter === 'enabled' || filter === 'failing' ? { filter } : {};
}
