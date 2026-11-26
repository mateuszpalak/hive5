import { describe, expect, it } from 'vitest';
import { NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS, type HiveNotification } from '@hive/contracts';
import { ActivityTracker, AWAY_AFTER_MS, HEARTBEAT_MS, HEARTBEATS_PER_WINDOW, IDLE_AFTER_MS, nativeNotificationAllowed, newClientId } from './activity';

function setup() {
  const env = { t: 0, visible: true, focus: true, beats: [] as number[], presence: [] as string[] };
  const tracker = new ActivityTracker({
    now: () => env.t,
    isVisible: () => env.visible,
    hasFocus: () => env.focus,
    heartbeat: () => env.beats.push(env.t),
    presence: (s) => env.presence.push(s),
  });
  return { env, tracker };
}

describe('ActivityTracker', () => {
  it('beats while actively used, often enough for the server window', () => {
    expect(HEARTBEATS_PER_WINDOW).toBeGreaterThanOrEqual(2);
    const { env, tracker } = setup();
    tracker.focusChanged();
    expect(env.beats).toEqual([0]);
    expect(env.presence).toEqual(['online']);
    for (let t = 10_000; t <= 80_000; t += 10_000) {
      env.t = t;
      tracker.input();
      tracker.tick();
    }
    expect(env.beats).toEqual([0, HEARTBEAT_MS + 5_000]);
    expect(env.presence).toEqual(['online']);
  });

  it('stops beating when idle or unfocused and resumes on input', () => {
    const { env, tracker } = setup();
    tracker.focusChanged();
    env.t = IDLE_AFTER_MS + 1;
    tracker.tick();
    expect(tracker.isActive()).toBe(false);
    expect(env.beats).toEqual([0]);
    env.t += 1_000;
    tracker.input();
    expect(env.beats).toHaveLength(2);
    env.focus = false;
    env.t += HEARTBEAT_MS * 2;
    tracker.tick();
    expect(env.beats).toHaveLength(2);
  });

  it('turns away when hidden or idle for long, online again on return', () => {
    const { env, tracker } = setup();
    tracker.focusChanged();
    env.visible = false;
    env.focus = false;
    tracker.focusChanged();
    expect(env.presence).toEqual(['online', 'away']);
    env.visible = true;
    env.focus = true;
    env.t = 1_000;
    tracker.focusChanged();
    expect(env.presence).toEqual(['online', 'away', 'online']);
    env.focus = false;
    env.t += AWAY_AFTER_MS;
    tracker.tick();
    expect(env.presence.at(-1)).toBe('away');
  });

  it('re-sends presence after a reconnect', () => {
    const { env, tracker } = setup();
    tracker.focusChanged();
    tracker.reconnected();
    expect(env.presence).toEqual(['online', 'online']);
  });
});

describe('nativeNotificationAllowed', () => {
  const n: HiveNotification = { id: 'n', kind: 'mention', title: 'T', body: 'B', createdAt: '' };
  it('holds native popups back only when ANOTHER client is active', () => {
    expect(nativeNotificationAllowed(n, { thisDeviceFocused: false, clientId: 'me' })).toBe(true);
    expect(nativeNotificationAllowed({ ...n, activeElsewhere: true, activeClientIds: ['other'] }, { thisDeviceFocused: false, clientId: 'me' })).toBe(false);
    expect(nativeNotificationAllowed({ ...n, activeElsewhere: true, activeClientIds: ['me'] }, { thisDeviceFocused: false, clientId: 'me' })).toBe(true);
    expect(nativeNotificationAllowed({ ...n, activeElsewhere: true }, { thisDeviceFocused: false, clientId: 'me' })).toBe(false);
    expect(nativeNotificationAllowed(n, { thisDeviceFocused: true, clientId: 'me' })).toBe(false);
  });

  it('client ids fit the server format', () => {
    expect(newClientId()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(newClientId(() => '!!')).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS).toBeGreaterThan(HEARTBEAT_MS);
  });
});
