import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_SOUND_DEFAULTS } from '@hive/contracts';
import { MIN_GAP_MS, buzz, resetBuzzThrottle, shouldBuzz, soundCategory, soundPrefs, type BuzzContext } from './notification-sound';
import { normalizeBuffer } from './sounds';

const ctx = (over: Partial<BuzzContext> = {}): BuzzContext => ({
  prefs: { ...NOTIFICATION_SOUND_DEFAULTS },
  foreground: true,
  pathname: '/dashboard',
  nativeAllowed: true,
  ...over,
});

describe('soundPrefs', () => {
  it('defaults: on, 60%, all three important events', () => {
    expect(soundPrefs({})).toEqual({ enabled: true, volume: 0.6, mentions: true, dms: true, decisions: true });
  });
  it('keeps stored values and clamps a broken volume', () => {
    expect(soundPrefs({ notificationSound: { enabled: false, dms: false, volume: 3 } })).toMatchObject({ enabled: false, dms: false, mentions: true, volume: 1 });
    expect(soundPrefs({ notificationSound: { volume: Number.NaN } }).volume).toBe(0.6);
  });
});

describe('soundCategory', () => {
  it('buzzes for mentions, DMs and decisions only', () => {
    expect(soundCategory('mention')).toBe('mentions');
    expect(soundCategory('dm')).toBe('dms');
    expect(soundCategory('approval')).toBe('decisions');
    for (const kind of ['thread', 'system', 'task', 'workflow', 'agent', 'reminder'] as const) expect(soundCategory(kind)).toBeNull();
  });
});

describe('shouldBuzz', () => {
  const dm = { kind: 'dm' as const, link: '/chat/c1?message=m1' };
  it('plays for a DM while I am elsewhere in the app', () => {
    expect(shouldBuzz(dm, ctx())).toBe(true);
  });
  it('is silent when the window shows that conversation', () => {
    expect(shouldBuzz(dm, ctx({ pathname: '/chat/c1' }))).toBe(false);
    // … but not when the window is in the background
    expect(shouldBuzz(dm, ctx({ pathname: '/chat/c1', foreground: false }))).toBe(true);
  });
  it('in the background: silent while I am active on another device', () => {
    expect(shouldBuzz(dm, ctx({ foreground: false, nativeAllowed: false }))).toBe(false);
  });
  it('respects the master switch, per-event toggles and volume 0', () => {
    expect(shouldBuzz(dm, ctx({ prefs: { ...NOTIFICATION_SOUND_DEFAULTS, enabled: false } }))).toBe(false);
    expect(shouldBuzz(dm, ctx({ prefs: { ...NOTIFICATION_SOUND_DEFAULTS, dms: false } }))).toBe(false);
    expect(shouldBuzz({ kind: 'mention', link: '/chat/c2' }, ctx({ prefs: { ...NOTIFICATION_SOUND_DEFAULTS, dms: false } }))).toBe(true);
    expect(shouldBuzz(dm, ctx({ prefs: { ...NOTIFICATION_SOUND_DEFAULTS, volume: 0 } }))).toBe(false);
  });
  it('a plain channel message never buzzes', () => {
    expect(shouldBuzz({ kind: 'system', link: '/chat/c3' }, ctx())).toBe(false);
  });
});

describe('buzz throttle', () => {
  beforeEach(() => resetBuzzThrottle());
  it('plays at most once per MIN_GAP_MS', () => {
    const play = vi.fn(() => true);
    expect(buzz(0.5, 10_000, play)).toBe(true);
    expect(buzz(0.5, 10_000 + MIN_GAP_MS - 1, play)).toBe(false);
    expect(buzz(0.5, 10_000 + MIN_GAP_MS, play)).toBe(true);
    expect(play).toHaveBeenCalledTimes(2);
    expect(play).toHaveBeenCalledWith(0.5);
  });
  it('a blocked play (audio not unlocked yet) does not start the throttle', () => {
    expect(buzz(0.5, 1_000, () => false)).toBe(false);
    expect(buzz(0.5, 1_001, () => true)).toBe(true);
  });
  it('is shared between tabs (localStorage)', () => {
    expect(buzz(0.5, 50_000, () => true)).toBe(true);
    localStorage.setItem('hive.notificationSound.lastAt', String(80_000)); // another tab just buzzed
    expect(buzz(0.5, 81_000, () => true)).toBe(false);
  });
});

describe('normalizeBuffer', () => {
  it('scales to the RMS target without exceeding the peak ceiling', () => {
    const ch = new Float32Array(1000).map((_, i) => Math.sin(i / 5) * 0.02);
    const buffer = { numberOfChannels: 1, getChannelData: () => ch };
    normalizeBuffer(buffer);
    const rms = Math.sqrt(ch.reduce((s, v) => s + v * v, 0) / ch.length);
    expect(rms).toBeCloseTo(0.12, 2);
    const spike = new Float32Array(1000);
    spike[10] = 0.5;
    normalizeBuffer({ numberOfChannels: 1, getChannelData: () => spike });
    expect(Math.max(...spike)).toBeCloseTo(0.7, 5);
  });
});
