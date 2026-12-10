import { NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS, shouldSendNativeNotification, type HiveNotification } from '@hive/contracts';

export const HEARTBEAT_MS = 45_000;
export const IDLE_AFTER_MS = 90_000;
export const AWAY_AFTER_MS = 10 * 60_000;
const REFRESH_AFTER_MS = 5_000;

export const HEARTBEATS_PER_WINDOW = Math.floor(NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS / HEARTBEAT_MS);

export type PresenceStatusOut = 'online' | 'away';

export interface ActivityEnv {
  now(): number;
  isVisible(): boolean;
  hasFocus(): boolean;
  heartbeat(): void;
  presence(status: PresenceStatusOut): void;
}

export class ActivityTracker {
  #env: ActivityEnv;
  #lastInput: number;
  #lastBeat: number | null = null;
  #lastPresence: PresenceStatusOut | null = null;

  constructor(env: ActivityEnv) {
    this.#env = env;
    this.#lastInput = env.now();
  }

  isActive(): boolean {
    const env = this.#env;
    return env.isVisible() && env.hasFocus() && env.now() - this.#lastInput < IDLE_AFTER_MS;
  }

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

  tick(): void {
    this.#evaluate(false);
  }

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

export function newClientId(random: () => string = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`): string {
  const id = random().replace(/[^A-Za-z0-9_-]/g, '');
  return id.length >= 8 ? id.slice(0, 64) : `c${Date.now().toString(36)}${id}`.padEnd(8, '0');
}

export const clientId = newClientId();

const INPUT_EVENTS = ['keydown', 'pointerdown', 'wheel', 'touchstart', 'mousemove'] as const;
const TICK_MS = 10_000;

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
      if (now - lastMove < 2_000) return;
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

export type NotificationActivityHints = Pick<HiveNotification, 'activeElsewhere' | 'activeClientIds'>;

export function nativeNotificationAllowed(notification: HiveNotification, opts: { thisDeviceFocused: boolean; clientId: string }): boolean {
  const ids = notification.activeClientIds;
  const activeElsewhere = Array.isArray(ids) ? ids.some((id) => id !== opts.clientId) : notification.activeElsewhere === true;
  return shouldSendNativeNotification({ activeElsewhere, thisDeviceFocused: opts.thisDeviceFocused });
}
