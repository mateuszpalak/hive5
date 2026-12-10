import { useEffect, useState } from 'react';

export const KEYBOARD_MIN_HEIGHT = 150;

const NO_KEYBOARD_INPUT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

export function isTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.getAttribute('inputmode') === 'none') return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) return !NO_KEYBOARD_INPUT.has(el.type) && !el.readOnly && !el.disabled;
  return el.isContentEditable || el.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') !== null;
}

export interface KeyboardProbe {
  focused: boolean;
  innerHeight: number;
  viewportHeight: number;
  baselineHeight: number;
}

export function isKeyboardOpen({ focused, innerHeight, viewportHeight, baselineHeight }: KeyboardProbe): boolean {
  if (!focused) return false;
  return Math.max(innerHeight - viewportHeight, baselineHeight - viewportHeight) >= KEYBOARD_MIN_HEIGHT;
}

export function useSoftKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    let baseline = { width: window.innerWidth, height: window.innerHeight };
    let focused = isTextEntry(document.activeElement);
    const update = () => {
      if (window.innerWidth !== baseline.width) baseline = { width: window.innerWidth, height: window.innerHeight };
      else if (window.innerHeight > baseline.height) baseline.height = window.innerHeight;
      const viewportHeight = vv ? vv.height * (vv.scale || 1) : window.innerHeight;
      setOpen(isKeyboardOpen({ focused, innerHeight: window.innerHeight, viewportHeight, baselineHeight: baseline.height }));
    };
    const onFocusIn = (e: FocusEvent) => {
      focused = isTextEntry(e.target);
      update();
    };
    const onFocusOut = (e: FocusEvent) => {
      focused = isTextEntry(e.relatedTarget);
      update();
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    vv?.addEventListener('resize', update);
    window.addEventListener('resize', update);
    update();
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      vv?.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return open;
}
