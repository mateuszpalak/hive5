import { createElement, Fragment, type ComponentType, type ReactNode } from 'react';
import type { ModuleMenuItem, ModuleMenuName, ModuleSlotEntry, ModuleSlotName, ModuleSlotProps, WebModule } from '../module-api';
import { isModuleOn, useModulesOff } from './org-modules';

type Registry = { [K in ModuleSlotName]: (ModuleSlotEntry<K> & { moduleId: string })[] };

const empty = (): Registry => ({
  'shell.topbar.before-search': [],
  'shell.topbar.end': [],
  'notice.avatar': [],
  'notice.actions': [],
  'channel.header': [],
  'channel.panel': [],
  'channel.options': [],
  'chat.composer.tools': [],
  'project.settings': [],
  'project.settings.repositories': [],
  'project.settings.integrations': [],
  'project.autonomy': [],
  'task.top': [],
  'task.panel': [],
  'task.card': [],
  'task.card.edge': [],
  'catalog.icon': [],
  'chat.agent-reply': [],
  'chat.message.after': [],
  'chat.dm.top': [],
  'profile.agent': [],
  'dashboard.decision': [],
  'dashboard.decision.details': [],
  'dashboard.limits': [],
  'dashboard.ask.tools': [],
  'workflow.run.changes': [],
  'workflow.run.diff': [],
  'run.panel': [],
  'workflow.run.decisions': [],
  'devices.hostRunner': [],
  'onboarding.device': [],
  'onboarding.ai': [],
  'onboarding.agents': [],
  'agents.device.sessions': [],
  'agents.run.environment': [],
  'agents.review.evidence': [],
  'devices.device.tools': [],
});
let registry: Registry = empty();
let menus: Record<ModuleMenuName, (ModuleMenuItem & { moduleId: string })[]> = { 'channel.create': [] };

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
  const nextMenus: Record<ModuleMenuName, (ModuleMenuItem & { moduleId: string })[]> = { 'channel.create': [] };
  for (const m of modules) for (const name of Object.keys(nextMenus) as ModuleMenuName[]) nextMenus[name].push(...(m.menuItems?.[name] ?? []).map((item) => ({ ...item, moduleId: m.id })));
  for (const name of Object.keys(nextMenus) as ModuleMenuName[]) nextMenus[name].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  menus = nextMenus;
}

export function moduleMenuItems(name: ModuleMenuName): readonly ModuleMenuItem[] {
  return menus[name].filter((item) => isModuleOn(item.moduleId));
}

export function slotEntries<K extends ModuleSlotName>(name: K): readonly (ModuleSlotEntry<K> & { moduleId: string })[] {
  return registry[name].filter((e) => isModuleOn(e.moduleId));
}

export function ModuleSlot<K extends ModuleSlotName>({ name, props }: { name: K; props: ModuleSlotProps[K] }): ReactNode {
  const off = useModulesOff();
  const entries = registry[name].filter((e) => !off.has(e.moduleId));
  if (!entries.length) return null;
  return createElement(
    Fragment,
    null,
    entries.map((e) => createElement(e.component as ComponentType<ModuleSlotProps[K]>, { key: `${e.moduleId}:${e.id}`, ...props })),
  );
}
