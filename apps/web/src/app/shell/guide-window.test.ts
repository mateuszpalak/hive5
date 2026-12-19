import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { closesGuideWindow, useGuideWindowChrome } from './guide-window';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Guide window Esc (PLQ-800)', () => {
  const esc = { key: 'Escape', defaultPrevented: false, isComposing: false };

  it('Esc closes the window when nothing else is open', () => {
    expect(closesGuideWindow(esc)).toBe(true);
    expect(closesGuideWindow({ ...esc, key: 'Enter' })).toBe(false);
    expect(closesGuideWindow({ ...esc, defaultPrevented: true })).toBe(false);
    expect(closesGuideWindow({ ...esc, isComposing: true })).toBe(false);
  });

  it('Esc first closes an open dialog or menu', () => {
    document.body.innerHTML = '<div role="dialog"></div>';
    expect(closesGuideWindow(esc)).toBe(false);
  });

  it('the hook closes the window on Esc and clears the page background for the rounded window', () => {
    const close = vi.fn(async () => {});
    const { unmount } = renderHook(() => useGuideWindowChrome(close));
    expect(document.body.style.background).toBe('transparent');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(close).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.body.style.background).toBe('');
  });
});
