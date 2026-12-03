/** The list's view, a tab on the Automations screen (D59): `?filter=enabled|failing` (default: all). */
export type AutomationsFilter = 'all' | 'enabled' | 'failing';

export function validateAutomationsSearch(search: Record<string, unknown>): { filter?: Exclude<AutomationsFilter, 'all'> } {
  const filter = search['filter'];
  return filter === 'enabled' || filter === 'failing' ? { filter } : {};
}
