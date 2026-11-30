/**
 * Status bar preferences — `UserSettings.statusBar` (PATCH /api/me/settings, follows the person to
 * every device). Absent = everything on.
 */
import type { UserSettings } from '@hive/contracts';
import { statusBarMessages } from './messages';

export type StatusBarItemId = 'limits' | 'host' | 'agents' | 'connection';

export interface StatusBarItemDef {
  id: StatusBarItemId;
  label: string;
  hint: string;
  /** only in the desktop app (reads this computer) */
  desktopOnly?: boolean;
}

/** in the order they appear on the bar */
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

export const STATUS_BAR_ITEMS: StatusBarItemDef[] = [item('limits'), item('agents'), item('host', true), item('connection')];

export interface StatusBarSettings {
  /** the whole bar is hidden */
  hidden?: boolean;
  /** item id → shown (absent = shown) */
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

/** items that can show on this platform (computer load needs the desktop app) */
export function availableItems(desktop: boolean): StatusBarItemDef[] {
  return STATUS_BAR_ITEMS.filter((i) => desktop || !i.desktopOnly);
}
