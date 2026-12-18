import type { UserSettings } from '@hive/contracts';
import { statusBarMessages } from './messages';

export type StatusBarItemId = 'limits' | 'host' | 'machines' | 'agents' | 'connection';

export interface StatusBarItemDef {
  id: StatusBarItemId;
  label: string;
  hint: string;
  desktopOnly?: boolean;
}

const item = (id: StatusBarItemId, desktopOnly?: true): StatusBarItemDef => ({
  id,
  get label() {
    return statusBarMessages.t(`item.${id}`);
  },
  get hint() {
    return statusBarMessages.t(`item.${id}.hint`);
  },
  ...(desktopOnly ? { desktopOnly } : {}),
});

export const STATUS_BAR_ITEMS: StatusBarItemDef[] = [item('limits'), item('agents'), item('host', true), item('machines'), item('connection')];

export interface StatusBarSettings {
  hidden?: boolean;
  items?: Partial<Record<StatusBarItemId, boolean>>;
}

export interface ResolvedStatusBar {
  visible: boolean;
  items: Record<StatusBarItemId, boolean>;
}

export function readStatusBar(settings: UserSettings): StatusBarSettings {
  const raw = settings['statusBar'];
  return raw && typeof raw === 'object' ? (raw as StatusBarSettings) : {};
}

export function resolveStatusBar(s: StatusBarSettings): ResolvedStatusBar {
  const items = Object.fromEntries(STATUS_BAR_ITEMS.map(({ id }) => [id, s.items?.[id] !== false])) as Record<StatusBarItemId, boolean>;
  return { visible: s.hidden !== true, items };
}

export function withItem(s: StatusBarSettings, id: StatusBarItemId, on: boolean): StatusBarSettings {
  return { ...s, items: { ...s.items, [id]: on } };
}

export function withVisible(s: StatusBarSettings, visible: boolean): StatusBarSettings {
  return { ...s, hidden: !visible };
}

export function availableItems(desktop: boolean): StatusBarItemDef[] {
  return STATUS_BAR_ITEMS.filter((i) => desktop || !i.desktopOnly);
}
