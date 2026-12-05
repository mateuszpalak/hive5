import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { isKeyboardOpen, isTextEntry, KEYBOARD_MIN_HEIGHT, useSoftKeyboardOpen } from './soft-keyboard';

describe('isKeyboardOpen', () => {
  const phone = { innerHeight: 844, viewportHeight: 844, baselineHeight: 844 };

  it('needs a focused text field', () => {
    expect(isKeyboardOpen({ ...phone, focused: false, viewportHeight: 500 })).toBe(false);
    expect(isKeyboardOpen({ ...phone, focused: true, viewportHeight: 500 })).toBe(true);
  });

  it('mobile Safari / Chrome: the visual viewport shrinks, the layout viewport stays', () => {
    expect(isKeyboardOpen({ ...phone, focused: true, viewportHeight: 844 - KEYBOARD_MIN_HEIGHT })).toBe(true);
    // a collapsing browser bar or a small zoom is not a keyboard
    expect(isKeyboardOpen({ ...phone, focused: true, viewportHeight: 844 - KEYBOARD_MIN_HEIGHT + 1 })).toBe(false);
  });

  it('a webview that resizes the page: innerHeight itself shrinks below the baseline', () => {
    expect(isKeyboardOpen({ focused: true, innerHeight: 520, viewportHeight: 520, baselineHeight: 844 })).toBe(true);
  });

  it('a hardware keyboard (focus, nothing shrinks) keeps the bar', () => {
    expect(isKeyboardOpen({ ...phone, focused: true })).toBe(false);
  });
});

describe('isTextEntry', () => {
  afterEach(cleanup);
  const el = (html: string) => {
    const { container } = render(<div dangerouslySetInnerHTML={{ __html: html }} />);
    return container.querySelector('[data-x]');
  };

  it('text inputs, textareas and contenteditable take typing', () => {
    expect(isTextEntry(el('<input data-x>'))).toBe(true);
    expect(isTextEntry(el('<input data-x type="search">'))).toBe(true);
    expect(isTextEntry(el('<textarea data-x></textarea>'))).toBe(true);
    expect(isTextEntry(el('<div contenteditable="true"><p data-x>hi</p></div>'))).toBe(true);
  });

  it('buttons, checkboxes, selects, read-only fields and inputmode=none do not bring a keyboard', () => {
    expect(isTextEntry(el('<input data-x type="checkbox">'))).toBe(false);
    expect(isTextEntry(el('<button data-x>ok</button>'))).toBe(false);
    expect(isTextEntry(el('<select data-x></select>'))).toBe(false);
    expect(isTextEntry(el('<input data-x readonly>'))).toBe(false);
    expect(isTextEntry(el('<textarea data-x disabled></textarea>'))).toBe(false);
    expect(isTextEntry(el('<input data-x inputmode="none">'))).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});

describe('useSoftKeyboardOpen', () => {
  /** a fake visual viewport whose height the test sets, as the keyboard would */
  class FakeViewport extends EventTarget {
    height = 844;
    scale = 1;
  }
  let vv: FakeViewport;
  const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');

  beforeEach(() => {
    vv = new FakeViewport();
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  });
  afterEach(() => {
    cleanup();
    if (original) Object.defineProperty(window, 'visualViewport', original);
    else delete (window as { visualViewport?: unknown }).visualViewport;
  });

  const keyboard = (height: number) =>
    act(() => {
      vv.height = 844 - height;
      vv.dispatchEvent(new Event('resize'));
    });

  it('turns on with focus plus a shrunken viewport and off on blur', () => {
    const { container } = render(<textarea />);
    const field = container.querySelector('textarea')!;
    const { result } = renderHook(() => useSoftKeyboardOpen());
    expect(result.current).toBe(false);
    act(() => field.focus());
    // focused, but the keyboard is not up yet
    expect(result.current).toBe(false);
    keyboard(320);
    expect(result.current).toBe(true);
    act(() => field.blur());
    expect(result.current).toBe(false);
  });

  it('turns off when the keyboard closes but the field keeps the focus', () => {
    const { container } = render(<input />);
    const { result } = renderHook(() => useSoftKeyboardOpen());
    act(() => container.querySelector('input')!.focus());
    keyboard(320);
    expect(result.current).toBe(true);
    keyboard(0);
    expect(result.current).toBe(false);
  });

  it('a shrinking viewport without a focused field (pinch zoom, a sheet) changes nothing', () => {
    const { result } = renderHook(() => useSoftKeyboardOpen());
    keyboard(320);
    expect(result.current).toBe(false);
  });

  it('a webview that resizes the window for the keyboard (innerHeight shrinks)', () => {
    const { container } = render(<input />);
    const { result } = renderHook(() => useSoftKeyboardOpen());
    act(() => container.querySelector('input')!.focus());
    act(() => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 520 });
      vv.height = 520;
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current).toBe(true);
  });
});
