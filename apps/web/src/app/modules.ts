import type { WebModule } from '@/module-api';
import { registerModuleSlots } from '@/lib/slots';
import { registerModuleContributions } from '@/lib/provides';

/** All web modules, auto-discovered from src/modules/<name>/module.tsx (default export). */
const found = import.meta.glob<{ default?: WebModule }>('../modules/*/module.tsx', { eager: true });

export const webModules: WebModule[] = Object.entries(found)
  .map(([path, mod]) => {
    if (!mod.default) console.warn(`[hive] ${path} has no default export (defineWebModule)`);
    return mod.default;
  })
  .filter((m): m is WebModule => Boolean(m))
  .sort((a, b) => a.id.localeCompare(b.id));

registerModuleSlots(webModules);
registerModuleContributions(webModules);

export const navItems = webModules.flatMap((m) => m.navItems ?? []).sort((a, b) => a.order - b.order);
export const sectionRoutes = webModules.flatMap((m) => m.sectionRoutes ?? []);
export const sidebarSections = webModules.flatMap((m) => m.sidebarSections ?? []).sort((a, b) => a.order - b.order);
export const sidebarCountHooks = webModules.flatMap((m) => (m.useSidebarCounts ? [m.useSidebarCounts] : []));
export const settingsPanels = webModules.flatMap((m) => m.settingsPanels ?? []).sort((a, b) => a.order - b.order);
export const moduleProviders = webModules.flatMap((m) => (m.Provider ? [m.Provider] : []));
export const moduleBackgrounds = webModules.flatMap((m) => (m.Background ? [{ id: m.id, Component: m.Background }] : []));

// PLQ-639 (D86): which module registered an item, so the shell can hide what belongs to a module switched off in the org
const owners = new WeakMap<object, string>();
for (const m of webModules) {
  for (const item of [...(m.navItems ?? []), ...(m.sidebarSections ?? []), ...(m.sectionRoutes ?? []), ...(m.settingsPanels ?? []), ...(m.settingsCards ?? []), ...(m.paletteCommands ?? [])])
    owners.set(item, m.id);
  if (m.useSidebarCounts) owners.set(m.useSidebarCounts, m.id);
}

/** the web module that registered a nav item, sidebar section, section route, settings panel or card, palette command or counts hook */
export function moduleOf(item: object): string | undefined {
  return owners.get(item);
}
