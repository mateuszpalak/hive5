import { useEffect, useState } from 'react';

/** how much of the screen the on-screen keyboard must take before it counts as open (smaller: a browser bar, a zoom) */
export const KEYBOARD_MIN_HEIGHT = 150;

/** input types that never bring up the on-screen keyboard */
const NO_KEYBOARD_INPUT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** Whether focusing `el` brings up the on-screen keyboard: a text input, a textarea or contenteditable that takes typing. */
export function isTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.getAttribute('inputmode') === 'none') return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) return !NO_KEYBOARD_INPUT.has(el.type) && !el.readOnly && !el.disabled;
  return el.isContentEditable || el.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') !== null;
}

export interface KeyboardProbe {
  /** a text field has the focus */
  focused: boolean;
  /** `window.innerHeight`: the layout viewport */
  innerHeight: number;
  /** the visual viewport's height at scale 1 (`visualViewport.height * scale`) */
  viewportHeight: number;
  /** the tallest layout viewport seen at this width: what the page had before a webview resized it for the keyboard */
  baselineHeight: number;
}

/**
 * The on-screen keyboard is open when a text field has the focus and the screen lost at least
 * `KEYBOARD_MIN_HEIGHT` to it, measured either way a browser makes room: mobile Safari and Chrome
 * shrink the visual viewport (`innerHeight - viewportHeight`), a webview that resizes the page
 * (the Android webview, `interactive-widget=resizes-content`) shrinks `innerHeight` itself
 * (`baselineHeight - innerHeight`). Focus alone is not enough: a hardware keyboard, or a phone that
 * closed its keyboard but kept the focus (Android's back button), leaves the screen as it was.
 */
export function isKeyboardOpen({ focused, innerHeight, viewportHeight, baselineHeight }: KeyboardProbe): boolean {
  if (!focused) return false;
  return Math.max(innerHeight - viewportHeight, baselineHeight - viewportHeight) >= KEYBOARD_MIN_HEIGHT;
}

/**
 * True while the on-screen keyboard is up (see `isKeyboardOpen`): follows focus of text fields and
 * the visual viewport / window resizes, and turns false on blur. Phone chrome (the bottom tab bar)
 * hides itself while it is true, so the keyboard does not leave a sliver of screen for the content.
 */
export function useSoftKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    let baseline = { width: window.innerWidth, height: window.innerHeight };
    let focused = isTextEntry(document.activeElement);
    const update = () => {
      // a rotation (a new width) starts a new baseline; otherwise the tallest height wins
      if (window.innerWidth !== baseline.width) baseline = { width: window.innerWidth, height: window.innerHeight };
      else if (window.innerHeight > baseline.height) baseline.height = window.innerHeight;
      const viewportHeight = vv ? vv.height * (vv.scale || 1) : window.innerHeight;
      setOpen(isKeyboardOpen({ focused, innerHeight: window.innerHeight, viewportHeight, baselineHeight: baseline.height }));
    };
    const onFocusIn = (e: FocusEvent) => {
      focused = isTextEntry(e.target);
      update();
    };
    // `relatedTarget`: where the focus goes (null when it leaves for the page), so a jump from one field to the next keeps it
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
