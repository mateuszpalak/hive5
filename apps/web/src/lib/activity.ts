import { NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS, shouldSendNativeNotification, type HiveNotification } from '@hive/contracts';

/**
 * PLAN §15.1 p.6 — „natywne powiadomienia są wstrzymane, gdy użytkownik jest aktywny w aplikacji
 * na innym urządzeniu".
 *
 * Client side of the activity heartbeat. While this window is visible, focused and the person used
 * the keyboard/mouse recently, the shell reports activity (`POST /api/chat/activity` with an opaque
 * per-window `clientId`) every HEARTBEAT_MS — well inside the server's
 * NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS. The server lists the active clients in every notification
 * (`activeClientIds`), and a window shows a native popup only when no OTHER client is active.
 *
 * The same tracker drives WS presence: `away` when the window is hidden or after AWAY_AFTER_MS
 * without input, `online` otherwise.
 */

export const HEARTBEAT_MS = 45_000;
/** no keyboard/mouse input for this long → not "active" (no heartbeats) */
export const IDLE_AFTER_MS = 90_000;
/** … and after this long the presence turns `away` for others */
export const AWAY_AFTER_MS = 10 * 60_000;
/** a focus change re-sends the heartbeat at most this often */
const REFRESH_AFTER_MS = 5_000;

/** heartbeats per server window (≥ 2, so one late timer doesn't make the device look inactive) */
export const HEARTBEATS_PER_WINDOW = Math.floor(NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS / HEARTBEAT_MS);

export type PresenceStatusOut = 'online' | 'away';

export interface ActivityEnv {
  now(): number;
  isVisible(): boolean;
  hasFocus(): boolean;
  /** report "this client is actively used" to the server */
  heartbeat(): void;
  /** WS presence for others */
  presence(status: PresenceStatusOut): void;
}

/** State machine driven by `input()`, `focusChanged()`, `tick()` and `reconnected()`. */
export class ActivityTracker {
  #env: ActivityEnv;
  #lastInput: number;
  #lastBeat: number | null = null;
  #lastPresence: PresenceStatusOut | null = null;

  constructor(env: ActivityEnv) {
    this.#env = env;
    this.#lastInput = env.now();
  }

  /** actively used right now: visible, focused and recent input */
  isActive(): boolean {
    const env = this.#env;
    return env.isVisible() && env.hasFocus() && env.now() - this.#lastInput < IDLE_AFTER_MS;
  }

  /** what others should see */
  presence(): PresenceStatusOut {
    if (!this.#env.isVisible()) return 'away';
    return this.#env.now() - this.#lastInput >= AWAY_AFTER_MS ? 'away' : 'online';
  }

  input(): void {
    const wasActive = this.isActive();
    this.#lastInput = this.#env.now();
    this.#evaluate(!wasActive);
  }

  focusChanged(): void {
    if (this.#env.isVisible() && this.#env.hasFocus()) this.#lastInput = this.#env.now();
    this.#evaluate(true);
  }

  /** periodic check (every few seconds) */
  tick(): void {
    this.#evaluate(false);
  }

  /** the WS connection was (re)established: the server forgot our presence */
  reconnected(): void {
    this.#lastPresence = null;
    this.#evaluate(false);
  }

  #evaluate(changed: boolean): void {
    const now = this.#env.now();
    if (this.isActive()) {
      const due = this.#lastBeat === null || now - this.#lastBeat >= (changed ? REFRESH_AFTER_MS : HEARTBEAT_MS);
      if (due) {
        this.#lastBeat = now;
        this.#env.heartbeat();
      }
    }
    const status = this.presence();
    if (status !== this.#lastPresence) {
      this.#lastPresence = status;
      this.#env.presence(status);
    }
  }
}

/** Opaque id of this window/tab for the activity endpoint (`[A-Za-z0-9_-]{8,64}`). */
export function newClientId(random: () => string = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`)): string {
  const id = random().replace(/[^A-Za-z0-9_-]/g, '');
  return id.length >= 8 ? id.slice(0, 64) : `c${Date.now().toString(36)}${id}`.padEnd(8, '0');
}

/** this window's client id (one per page load; a reload is a new client) */
export const clientId = newClientId();

const INPUT_EVENTS = ['keydown', 'pointerdown', 'wheel', 'touchstart', 'mousemove'] as const;
const TICK_MS = 10_000;

/** Wire an ActivityTracker to the DOM. Returns stop. */
export function startActivityHeartbeat(opts: { heartbeat(): void; presence(status: PresenceStatusOut): void; onReconnect(fn: () => void): () => void }): () => void {
  if (typeof window === 'undefined') return () => {};
  const tracker = new ActivityTracker({
    now: () => Date.now(),
    isVisible: () => document.visibilityState === 'visible',
    hasFocus: () => document.hasFocus(),
    heartbeat: opts.heartbeat,
    presence: opts.presence,
  });
  let lastMove = 0;
  const onInput = (e: Event) => {
    if (e.type === 'mousemove') {
      const now = Date.now();
      if (now - lastMove < 2_000) return; // mousemove is noisy
      lastMove = now;
    }
    tracker.input();
  };
  const onFocus = () => tracker.focusChanged();
  for (const ev of INPUT_EVENTS) window.addEventListener(ev, onInput, { passive: true, capture: true });
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onFocus);
  document.addEventListener('visibilitychange', onFocus);
  const timer = setInterval(() => tracker.tick(), TICK_MS);
  const offReconnect = opts.onReconnect(() => tracker.reconnected());
  tracker.focusChanged();
  return () => {
    for (const ev of INPUT_EVENTS) window.removeEventListener(ev, onInput, { capture: true });
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onFocus);
    document.removeEventListener('visibilitychange', onFocus);
    clearInterval(timer);
    offReconnect();
  };
}

/** Delivery hints the server adds to notification payloads (chat module, PLAN §15.1 p.6). */
export type NotificationActivityHints = Pick<HiveNotification, 'activeElsewhere' | 'activeClientIds'>;

/** Should this window show a native (OS) notification for `notification`? */
export function nativeNotificationAllowed(notification: HiveNotification, opts: { thisDeviceFocused: boolean; clientId: string }): boolean {
  const ids = notification.activeClientIds;
  // with the client list, only OTHER clients count; without it, trust the flag
  const activeElsewhere = Array.isArray(ids) ? ids.some((id) => id !== opts.clientId) : notification.activeElsewhere === true;
  return shouldSendNativeNotification({ activeElsewhere, thisDeviceFocused: opts.thisDeviceFocused });
}
