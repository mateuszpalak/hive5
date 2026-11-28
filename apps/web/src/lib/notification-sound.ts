import { NOTIFICATION_SOUND_DEFAULTS, type HiveNotification, type NotificationSoundSettings, type UserSettings } from '@hive/contracts';
import { isLinkOnScreen } from './links';
import { playSound, type SoundEvent } from './sounds';

/**
 * PLQ-411 / W6 — when an event sound plays: important events only (a mention of me, a message in my
 * DM, a decision waiting for me, the outcome of work I started), never for the thing I'm looking at,
 * at most once per MIN_GAP_MS across all tabs of this browser. The „sent” tick answers my own action
 * in this window, so it has its own short gap and never holds the others back.
 */

export const MIN_GAP_MS = 3_000;
export const SENT_GAP_MS = 800;
const LAST_KEY = 'hive.notificationSound.lastAt';

/** a per-event switch in Ustawienia → Powiadomienia → Dźwięki */
export type SoundToggle = Exclude<keyof NotificationSoundSettings, 'enabled' | 'volume'>;
/** PR #21 categories (the three notification kinds that buzz) */
export type SoundCategory = 'mentions' | 'dms' | 'decisions';

export const SOUND_TOGGLE: Readonly<Record<SoundEvent, SoundToggle>> = {
  sent: 'sent',
  mention: 'mentions',
  dm: 'dms',
  decision: 'decisions',
  approved: 'approved',
  runDone: 'runDone',
  error: 'errors',
  handoff: 'handoffs',
};

export type SoundPrefs = Required<NotificationSoundSettings>;

export function soundPrefs(settings: UserSettings): SoundPrefs {
  const s = settings.notificationSound ?? {};
  const volume = typeof s.volume === 'number' && Number.isFinite(s.volume) ? Math.max(0, Math.min(1, s.volume)) : NOTIFICATION_SOUND_DEFAULTS.volume;
  const flag = (k: Exclude<keyof NotificationSoundSettings, 'volume'>) => (typeof s[k] === 'boolean' ? s[k] : NOTIFICATION_SOUND_DEFAULTS[k]);
  return {
    enabled: flag('enabled'),
    volume,
    mentions: flag('mentions'),
    dms: flag('dms'),
    decisions: flag('decisions'),
    sent: flag('sent'),
    approved: flag('approved'),
    runDone: flag('runDone'),
    errors: flag('errors'),
    handoffs: flag('handoffs'),
  };
}

/** mention → wzmianki, dm → wiadomości prywatne, approval (gates, tool approvals, handoffs, reviews) → decyzje */
export function soundCategory(kind: HiveNotification['kind']): SoundCategory | null {
  if (kind === 'mention') return 'mentions';
  if (kind === 'dm') return 'dms';
  if (kind === 'approval') return 'decisions';
  return null;
}

/** which sound a notification makes (null: none) */
export function notificationSound(kind: HiveNotification['kind']): SoundEvent | null {
  if (kind === 'mention') return 'mention';
  if (kind === 'dm') return 'dm';
  if (kind === 'approval') return 'decision';
  return null;
}

export interface BuzzContext {
  prefs: SoundPrefs;
  /** this window is visible and focused */
  foreground: boolean;
  /** the current location: path with its query (the `?c=` tab of a DM counts, see isLinkOnScreen) */
  pathname: string;
  /** a native/browser popup may be shown on this device (false while I'm active on another one) */
  nativeAllowed: boolean;
}

/** Is this event switched on (master switch, its own switch, volume above 0)? */
export function soundEnabled(event: SoundEvent, prefs: SoundPrefs): boolean {
  return prefs.enabled && prefs[SOUND_TOGGLE[event]] && prefs.volume > 0;
}

/**
 * Should `event` about `link` play here (before throttling)? Looking right at it: silent. In the
 * background: only when this device may pop up a notification (no ringing everywhere at once).
 */
export function shouldPlay(event: SoundEvent, link: string | null | undefined, ctx: BuzzContext): boolean {
  if (!soundEnabled(event, ctx.prefs)) return false;
  // my own message: only the window I typed it in
  if (event === 'sent') return ctx.foreground;
  if (ctx.foreground && link && isLinkOnScreen(link, ctx.pathname)) return false;
  if (!ctx.foreground && !ctx.nativeAllowed) return false;
  return true;
}

/** Should this notification buzz (before throttling)? */
export function shouldBuzz(notification: Pick<HiveNotification, 'kind' | 'link'>, ctx: BuzzContext): boolean {
  const event = notificationSound(notification.kind);
  return !!event && shouldPlay(event, notification.link, ctx);
}

let lastAt = 0;
let lastSentAt = 0;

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

/** Throttled playback of one event; true when the sound actually started. */
export function play(event: SoundEvent, volume: number, now = Date.now(), player: (event: SoundEvent, volume: number) => boolean = playSound): boolean {
  if (event === 'sent') {
    if (lastSentAt > 0 && now >= lastSentAt && now - lastSentAt < SENT_GAP_MS) return false;
    if (!player(event, volume)) return false;
    lastSentAt = now;
    return true;
  }
  const last = Math.max(lastAt, sharedLastAt());
  if (last > 0 && now >= last && now - last < MIN_GAP_MS) return false;
  if (!player(event, volume)) return false;
  lastAt = now;
  setSharedLastAt(now);
  return true;
}

/** PR #21 entry point: the throttled bee buzz (the DM sound) */
export function buzz(volume: number, now = Date.now(), player: (volume: number) => boolean = (v) => playSound('dm', v)): boolean {
  return play('dm', volume, now, (_event, v) => player(v));
}

/** tests */
export function resetBuzzThrottle(): void {
  lastAt = 0;
  lastSentAt = 0;
  try {
    localStorage.removeItem(LAST_KEY);
  } catch {
    /* ignore */
  }
}
