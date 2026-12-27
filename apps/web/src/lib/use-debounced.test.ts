import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useDebounced } from './use-debounced';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('useDebounced', () => {
  it('returns the last value once it has rested for the delay', () => {
    const { result, rerender } = renderHook(({ v }) => useDebounced(v, 200), { initialProps: { v: 'a' } });
    expect(result.current).toBe('a');
    rerender({ v: 'ab' });
    wait(150);
    rerender({ v: 'abc' });
    wait(150);
    expect(result.current).toBe('a');
    wait(50);
    expect(result.current).toBe('abc');
  });

  it('restarts the timer for a new object without a key', () => {
    const { result, rerender } = renderHook(({ v }) => useDebounced(v, 200), { initialProps: { v: { n: 1 } } });
    rerender({ v: { n: 2 } });
    wait(150);
    rerender({ v: { n: 2 } });
    wait(150);
    expect(result.current).toEqual({ n: 1 });
  });

  it('keeps the timer for an equal new object with a key', () => {
    const { result, rerender } = renderHook(({ v }) => useDebounced(v, 200, JSON.stringify(v)), { initialProps: { v: { n: 1 } } });
    rerender({ v: { n: 2 } });
    wait(150);
    rerender({ v: { n: 2 } });
    wait(50);
    expect(result.current).toEqual({ n: 2 });
  });
});
