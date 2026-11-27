import { NOTIFICATION_SOUND_DEFAULTS, type HiveNotification, type NotificationSoundSettings, type UserSettings } from '@hive/contracts';
import { isLinkOnScreen } from './links';
import { playBeeBuzz } from './sounds';

/**
 * PLQ-411 — when the bee buzz plays: important events only (a mention of me, a message in my DM, a
 * decision waiting for me), never for the conversation I'm looking at, at most once per
 * MIN_GAP_MS across all tabs of this browser.
 */

export const MIN_GAP_MS = 3_000;
const LAST_KEY = 'hive.notificationSound.lastAt';

export type SoundCategory = 'mentions' | 'dms' | 'decisions';

export function soundPrefs(settings: UserSettings): Required<NotificationSoundSettings> {
  const s = settings.notificationSound ?? {};
  const volume = typeof s.volume === 'number' && Number.isFinite(s.volume) ? Math.max(0, Math.min(1, s.volume)) : NOTIFICATION_SOUND_DEFAULTS.volume;
  const flag = (k: Exclude<keyof NotificationSoundSettings, 'volume'>) => (typeof s[k] === 'boolean' ? s[k] : NOTIFICATION_SOUND_DEFAULTS[k]);
  return { enabled: flag('enabled'), volume, mentions: flag('mentions'), dms: flag('dms'), decisions: flag('decisions') };
}

/** mention → wzmianki, dm → wiadomości prywatne, approval (gates, tool approvals, handoffs, reviews) → decyzje */
export function soundCategory(kind: HiveNotification['kind']): SoundCategory | null {
  if (kind === 'mention') return 'mentions';
  if (kind === 'dm') return 'dms';
  if (kind === 'approval') return 'decisions';
  return null;
}

export interface BuzzContext {
  prefs: Required<NotificationSoundSettings>;
  /** this window is visible and focused */
  foreground: boolean;
  pathname: string;
  /** a native/browser popup may be shown on this device (false while I'm active on another one) */
  nativeAllowed: boolean;
}

/** Should this notification buzz (before throttling)? */
export function shouldBuzz(notification: Pick<HiveNotification, 'kind' | 'link'>, ctx: BuzzContext): boolean {
  const category = soundCategory(notification.kind);
  if (!category || !ctx.prefs.enabled || !ctx.prefs[category] || ctx.prefs.volume <= 0) return false;
  // looking right at it: silent
  if (ctx.foreground && isLinkOnScreen(notification.link, ctx.pathname)) return false;
  // in the background: only when this device may pop up a notification (no ringing everywhere at once)
  if (!ctx.foreground && !ctx.nativeAllowed) return false;
  return true;
}

let lastAt = 0;

function sharedLastAt(): number {
  try {
    return Number(localStorage.getItem(LAST_KEY)) || 0;
  } catch {
    return 0;
  }
}

function setSharedLastAt(at: number): void {
  try {
    localStorage.setItem(LAST_KEY, String(at));
  } catch {
    /* storage unavailable: the per-tab throttle still holds */
  }
}

/** Throttled playback; true when a buzz actually started. */
export function buzz(volume: number, now = Date.now(), play: (volume: number) => boolean = playBeeBuzz): boolean {
  const last = Math.max(lastAt, sharedLastAt());
  if (last > 0 && now >= last && now - last < MIN_GAP_MS) return false;
  if (!play(volume)) return false;
  lastAt = now;
  setSharedLastAt(now);
  return true;
}

/** tests */
export function resetBuzzThrottle(): void {
  lastAt = 0;
  try {
    localStorage.removeItem(LAST_KEY);
  } catch {
    /* ignore */
  }
}
