import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { getSplashSound, setSplashSound, useSplashSound } from './splash-sound';

describe('splash sound preference', () => {
  afterEach(() => localStorage.clear());

  it('is on by default and stored as the key splash.js reads', () => {
    expect(getSplashSound()).toBe(true);
    setSplashSound(false);
    expect(localStorage.getItem('hive.splash.sound')).toBe('off');
    expect(getSplashSound()).toBe(false);
    setSplashSound(true);
    expect(localStorage.getItem('hive.splash.sound')).toBeNull();
  });

  it('updates subscribed components', () => {
    const { result } = renderHook(() => useSplashSound());
    expect(result.current[0]).toBe(true);
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
  });
});
