import type { SettingsCard, SettingsCardSlot, WebModule } from '@/module-api';
import { webModules } from './modules';

/** Module cards of one settings slot, sorted by `order` (then module id for a stable order). */
export function collectSettingsCards(modules: readonly WebModule[], slot: SettingsCardSlot): SettingsCard[] {
  return modules
    .flatMap((m) => (m.settingsCards ?? []).filter((c) => c.slot === slot).map((c) => ({ card: c, module: m.id })))
    .sort((a, b) => a.card.order - b.card.order || a.module.localeCompare(b.module))
    .map((x) => x.card);
}

const cache = new Map<SettingsCardSlot, SettingsCard[]>();

export function settingsCardsFor(slot: SettingsCardSlot): SettingsCard[] {
  let list = cache.get(slot);
  if (!list) cache.set(slot, (list = collectSettingsCards(webModules, slot)));
  return list;
}
