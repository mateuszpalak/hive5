import { createElement, Fragment, type ComponentType, type ReactNode } from 'react';
import type { ModuleMenuItem, ModuleMenuName, ModuleSlotEntry, ModuleSlotName, ModuleSlotProps, WebModule } from '../module-api';

/**
 * Extension points that one web module renders and other modules fill (PLAN §15.1 p.10–12):
 * the chat channel header and side dock (canvas, pinned workflows) and the task page (gate rules
 * card); plus menu entries such as "New channel from a template" in the channel create menu.
 *
 * Modules never import each other; they declare `WebModule.slots` and the host renders
 * `<ModuleSlot name="…" props={…} />` from '@/shell'. The registry is filled once by
 * src/app/modules.ts (this file must not import it: import cycle with the globbed modules).
 */

type Registry = { [K in ModuleSlotName]: (ModuleSlotEntry<K> & { moduleId: string })[] };

const empty = (): Registry => ({
  'shell.banner': [],
  'notice.avatar': [],
  'notice.actions': [],
  'channel.header': [],
  'channel.panel': [],
  'channel.options': [],
  'chat.composer.tools': [],
  'chat.composer.context': [],
  'project.settings': [],
  'task.panel': [],
  'catalog.icon': [],
  'chat.agent-reply': [],
  'chat.message.after': [],
  'chat.dm.top': [],
  'profile.agent': [],
  'dashboard.decision': [],
  'dashboard.limits': [],
  'workflow.run.decisions': [],
  'devices.hostRunner': [],
  'onboarding.device': [],
  'onboarding.ai': [],
  'onboarding.agents': [],
  'agents.device.sessions': [],
});
let registry: Registry = empty();
let menus: Record<ModuleMenuName, ModuleMenuItem[]> = { 'channel.create': [] };

/** Collect the slot entries of all modules (sorted by `order`, then module id). */
export function registerModuleSlots(modules: readonly WebModule[]): void {
  const next = empty();
  for (const m of modules) {
    const slots = m.slots;
    if (!slots) continue;
    for (const name of Object.keys(next) as ModuleSlotName[]) {
      for (const entry of slots[name] ?? []) (next[name] as (ModuleSlotEntry<ModuleSlotName> & { moduleId: string })[]).push({ ...entry, moduleId: m.id } as never);
    }
  }
  for (const name of Object.keys(next) as ModuleSlotName[]) next[name].sort((a, b) => a.order - b.order || a.moduleId.localeCompare(b.moduleId));
  registry = next;
  const nextMenus: Record<ModuleMenuName, ModuleMenuItem[]> = { 'channel.create': [] };
  for (const m of modules) for (const name of Object.keys(nextMenus) as ModuleMenuName[]) nextMenus[name].push(...(m.menuItems?.[name] ?? []));
  for (const name of Object.keys(nextMenus) as ModuleMenuName[]) nextMenus[name].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  menus = nextMenus;
}

/** Entries other modules added to a menu (static, read during render). */
export function moduleMenuItems(name: ModuleMenuName): readonly ModuleMenuItem[] {
  return menus[name];
}

export function slotEntries<K extends ModuleSlotName>(name: K): readonly (ModuleSlotEntry<K> & { moduleId: string })[] {
  return registry[name];
}

/** Render every entry of a slot with the host's props (nothing when no module fills it). */
export function ModuleSlot<K extends ModuleSlotName>({ name, props }: { name: K; props: ModuleSlotProps[K] }): ReactNode {
  const entries = registry[name];
  if (!entries.length) return null;
  return createElement(
    Fragment,
    null,
    entries.map((e) => createElement(e.component as ComponentType<ModuleSlotProps[K]>, { key: `${e.moduleId}:${e.id}`, ...props })),
  );
}
