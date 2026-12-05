import type { UserSettings } from './domain.ts';

/**
 * W5: how the chat looks for one person (Settings → Appearance, and "Conversation appearance" in the
 * conversation menu). Stored in `UserSettings.chatAppearance`, so it follows the person to every
 * device; it never changes what others see.
 */
export type ChatLayout = 'flat' | 'bubbles';
export type ChatTextSize = 's' | 'm' | 'l';
export type ChatDensity = 'comfortable' | 'compact';
export type ChatWallpaper = 'none' | 'honeycomb' | 'meadow';

export interface ChatAppearance {
  layout: ChatLayout;
  textSize: ChatTextSize;
  density: ChatDensity;
  wallpaper: ChatWallpaper;
}

export const CHAT_LAYOUTS = ['flat', 'bubbles'] as const satisfies readonly ChatLayout[];
export const CHAT_TEXT_SIZES = ['s', 'm', 'l'] as const satisfies readonly ChatTextSize[];
export const CHAT_DENSITIES = ['comfortable', 'compact'] as const satisfies readonly ChatDensity[];
export const CHAT_WALLPAPERS = ['none', 'honeycomb', 'meadow'] as const satisfies readonly ChatWallpaper[];

/** what everyone sees until they change it: bubbles on the flat plane (D70) */
export const CHAT_APPEARANCE_DEFAULTS: ChatAppearance = { layout: 'bubbles', textSize: 'm', density: 'comfortable', wallpaper: 'none' };

/**
 * D72: the schema version written with every saved appearance. Before it existed a client saved
 * every field on any change, so a stored `layout: 'flat'` without it may be only the old W5 default;
 * migration 031 (core) moved those to bubbles once. A `'flat'` stored with this version is a choice
 * and stays.
 */
export const CHAT_APPEARANCE_VERSION = 2;

/** what `UserSettings.chatAppearance` holds: the look plus the schema version it was saved with */
export type StoredChatAppearance = Partial<ChatAppearance> & { version?: number };

export const CHAT_LAYOUT_LABELS: Record<ChatLayout, string> = { flat: 'Flat', bubbles: 'Bubbles' };
export const CHAT_TEXT_SIZE_LABELS: Record<ChatTextSize, string> = { s: 'S', m: 'M', l: 'L' };
/** spoken names for the S / M / L buttons */
export const CHAT_TEXT_SIZE_NAMES: Record<ChatTextSize, string> = { s: 'Small text', m: 'Medium text', l: 'Large text' };
export const CHAT_DENSITY_LABELS: Record<ChatDensity, string> = { comfortable: 'Comfortable', compact: 'Compact' };
export const CHAT_WALLPAPER_LABELS: Record<ChatWallpaper, string> = { none: 'None', honeycomb: 'Honeycomb', meadow: 'Meadow' };

const pick = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

/** the person's chat look; missing or unknown values fall back to the defaults one by one */
export function chatAppearanceOf(settings: Pick<UserSettings, 'chatAppearance'> | null | undefined): ChatAppearance {
  const raw: unknown = settings?.chatAppearance;
  const s = raw && typeof raw === 'object' ? (raw as Partial<Record<keyof ChatAppearance, unknown>>) : {};
  const d = CHAT_APPEARANCE_DEFAULTS;
  return {
    layout: pick(CHAT_LAYOUTS, s.layout, d.layout),
    textSize: pick(CHAT_TEXT_SIZES, s.textSize, d.textSize),
    density: pick(CHAT_DENSITIES, s.density, d.density),
    wallpaper: pick(CHAT_WALLPAPERS, s.wallpaper, d.wallpaper),
  };
}
