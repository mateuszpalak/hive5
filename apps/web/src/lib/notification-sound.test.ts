import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_SOUND_DEFAULTS } from '@hive/contracts';
import { MIN_GAP_MS, SENT_GAP_MS, SOUND_TOGGLE, buzz, notificationSound, play, resetBuzzThrottle, shouldBuzz, shouldPlay, soundCategory, soundPrefs, type BuzzContext } from './notification-sound';
import { normalizeBuffer, normalizeShortTerm, SOUND_EVENTS, SOUNDS } from './sounds';

const ctx = (over: Partial<BuzzContext> = {}): BuzzContext => ({
  prefs: { ...NOTIFICATION_SOUND_DEFAULTS },
  foreground: true,
  pathname: '/dashboard',
  nativeAllowed: true,
  ...over,
});

describe('soundPrefs', () => {
  it('defaults: on, 60%, every event except my own „sent” tick', () => {
    expect(soundPrefs({})).toEqual({ enabled: true, volume: 0.6, mentions: true, dms: true, decisions: true, sent: false, approved: true, runDone: true, errors: true, handoffs: true });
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

describe('W6 event sounds', () => {
  beforeEach(() => resetBuzzThrottle());
  it('every event has a synthesized sound, a switch and a short duration', () => {
    expect(SOUND_EVENTS).toHaveLength(8);
    for (const e of SOUND_EVENTS) {
      expect(SOUNDS[e].duration).toBeLessThanOrEqual(1);
      expect(SOUNDS[e].level).toBeGreaterThan(0);
      expect(SOUNDS[e].level).toBeLessThanOrEqual(1);
      expect(soundPrefs({})).toHaveProperty(SOUND_TOGGLE[e]);
    }
  });
  it('notifications map to mention / dm / decision', () => {
    expect(notificationSound('mention')).toBe('mention');
    expect(notificationSound('dm')).toBe('dm');
    expect(notificationSound('approval')).toBe('decision');
    expect(notificationSound('task')).toBeNull();
  });
  it('the sent tick plays only in the focused window and only when switched on', () => {
    const on = { ...NOTIFICATION_SOUND_DEFAULTS, sent: true };
    expect(shouldPlay('sent', null, ctx())).toBe(false); // off by default
    expect(shouldPlay('sent', null, ctx({ prefs: on }))).toBe(true);
    expect(shouldPlay('sent', null, ctx({ prefs: on, foreground: false }))).toBe(false);
  });
  it('a finished run is silent while I look at it, and respects its switch', () => {
    expect(shouldPlay('runDone', '/agents/runs/r1', ctx())).toBe(true);
    expect(shouldPlay('runDone', '/agents/runs/r1', ctx({ pathname: '/agents/runs/r1' }))).toBe(false);
    expect(shouldPlay('error', '/agents/runs/r1', ctx({ prefs: { ...NOTIFICATION_SOUND_DEFAULTS, errors: false } }))).toBe(false);
    expect(shouldPlay('handoff', null, ctx({ foreground: false, nativeAllowed: false }))).toBe(false);
  });
  it('the sent tick has its own short gap and never holds back the shared throttle', () => {
    const player = vi.fn(() => true);
    expect(play('sent', 0.5, 1_000, player)).toBe(true);
    expect(play('sent', 0.5, 1_000 + SENT_GAP_MS - 1, player)).toBe(false);
    expect(play('mention', 0.5, 1_100, player)).toBe(true);
    expect(play('approved', 0.5, 1_200, player)).toBe(false); // shared gap after the mention
    expect(player).toHaveBeenCalledWith('mention', 0.5);
  });
});

describe('normalizeShortTerm', () => {
  it('brings a short tick and a long tone to the same short-term loudness', () => {
    const sr = 1000;
    const tick = new Float32Array(400);
    for (let i = 0; i < 60; i++) tick[i] = Math.sin(i) * 0.05;
    const tone = new Float32Array(1000).map((_, i) => Math.sin(i / 3) * 0.3);
    const window = (ch: Float32Array) => {
      let best = 0;
      for (let i = 0; i + 50 <= ch.length; i++) best = Math.max(best, Math.sqrt(ch.slice(i, i + 50).reduce((s, v) => s + v * v, 0) / 50));
      return best;
    };
    normalizeShortTerm({ numberOfChannels: 1, sampleRate: sr, getChannelData: () => tick });
    normalizeShortTerm({ numberOfChannels: 1, sampleRate: sr, getChannelData: () => tone });
    expect(window(tick)).toBeCloseTo(window(tone), 2);
    expect(Math.max(...tone.map(Math.abs))).toBeLessThanOrEqual(0.7 + 1e-6);
  });
});
