import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { matchesMedia, prefersReducedMotion, REDUCED_MOTION_QUERY, useMediaQuery, usePrefersReducedMotion } from './use-media-query';

function fakeMedia(initial: Record<string, boolean>) {
  const state = { ...initial };
  const listeners = new Map<string, Set<() => void>>();
  const matchMedia = vi.fn((query: string) => ({
    media: query,
    get matches() {
      return state[query] ?? false;
    },
    addEventListener: (_: string, fn: () => void) => {
      const set = listeners.get(query) ?? new Set();
      set.add(fn);
      listeners.set(query, set);
    },
    removeEventListener: (_: string, fn: () => void) => listeners.get(query)?.delete(fn),
  }));
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    set(query: string, value: boolean) {
      state[query] = value;
      listeners.get(query)?.forEach((fn) => fn());
    },
    listenerCount: (query: string) => listeners.get(query)?.size ?? 0,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('matchesMedia', () => {
  it('reads the current match', () => {
    fakeMedia({ '(max-width: 639px)': true });
    expect(matchesMedia('(max-width: 639px)')).toBe(true);
    expect(matchesMedia('(min-width: 1024px)')).toBe(false);
  });

  it('returns the fallback when matchMedia is missing', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(matchesMedia('(min-width: 768px)')).toBe(false);
    expect(matchesMedia('(min-width: 768px)', true)).toBe(true);
  });

  it('prefersReducedMotion follows the reduced motion query', () => {
    fakeMedia({ [REDUCED_MOTION_QUERY]: true });
    expect(prefersReducedMotion()).toBe(true);
  });
});

describe('useMediaQuery', () => {
  it('follows changes and unsubscribes on unmount', () => {
    const media = fakeMedia({ '(max-width: 639px)': false });
    const { result, unmount } = renderHook(() => useMediaQuery('(max-width: 639px)'));
    expect(result.current).toBe(false);
    act(() => media.set('(max-width: 639px)', true));
    expect(result.current).toBe(true);
    expect(media.listenerCount('(max-width: 639px)')).toBe(1);
    unmount();
    expect(media.listenerCount('(max-width: 639px)')).toBe(0);
  });

  it('resubscribes when the query changes', () => {
    const media = fakeMedia({ a: true, b: false });
    const { result, rerender } = renderHook(({ q }) => useMediaQuery(q), { initialProps: { q: 'a' } });
    expect(result.current).toBe(true);
    rerender({ q: 'b' });
    expect(result.current).toBe(false);
    expect(media.listenerCount('a')).toBe(0);
    expect(media.listenerCount('b')).toBe(1);
  });

  it('uses the fallback without matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(renderHook(() => useMediaQuery('(min-width: 768px)', true)).result.current).toBe(true);
    expect(renderHook(() => useMediaQuery('(min-width: 768px)')).result.current).toBe(false);
  });

  it('usePrefersReducedMotion reacts to the system setting', () => {
    const media = fakeMedia({ [REDUCED_MOTION_QUERY]: false });
    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(false);
    act(() => media.set(REDUCED_MOTION_QUERY, true));
    expect(result.current).toBe(true);
  });
});
