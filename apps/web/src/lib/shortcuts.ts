/**
 * Keyboard shortcuts of the shell (PLAN §15.1 p.1). A shortcut is written as `mod+shift+k`:
 * `mod` is ⌘ on macOS/iOS and Ctrl elsewhere; `alt` is ⌥ on macOS.
 */

import { libMessages } from './messages';

export type ShortcutGroup = 'navigation' | 'chat' | 'general';

export interface ShortcutDef {
  id: string;
  keys: string;
  /** group in the help dialog */
  group: ShortcutGroup;
}

export const SHELL_SHORTCUTS = [
  { id: 'palette', keys: 'mod+k', group: 'navigation' },
  { id: 'new-message', keys: 'mod+shift+k', group: 'chat' },
  { id: 'prev-unread', keys: 'alt+arrowup', group: 'navigation' },
  { id: 'next-unread', keys: 'alt+arrowdown', group: 'navigation' },
  // ⌘J / Ctrl+J (Chrome's downloads on Windows/Linux, Safari's "jump to selection"): taken over in the app
  { id: 'next-waiting', keys: 'mod+j', group: 'navigation' },
  { id: 'mark-read', keys: 'escape', group: 'chat' },
  // ⌘B stays free for bold in text fields (and is Firefox's bookmarks sidebar)
  { id: 'toggle-sidebar', keys: 'mod+\\', group: 'navigation' },
  // ⇧⌘\ is Safari's tab overview; ⌥⌘\ mirrors ⌘\ for the panel on the other side
  { id: 'toggle-right-panel', keys: 'mod+alt+\\', group: 'navigation' },
  { id: 'help', keys: 'mod+/', group: 'general' },
] as const satisfies readonly ShortcutDef[];

export type ShellShortcutId = (typeof SHELL_SHORTCUTS)[number]['id'];

/** Shortcuts shown in the help dialog that are handled elsewhere (no global listener). */
export const OTHER_SHORTCUTS = [
  { id: 'send', keys: 'enter', group: 'chat' },
  { id: 'newline', keys: 'shift+enter', group: 'chat' },
  { id: 'save', keys: 'mod+s', group: 'general' },
  { id: 'submit', keys: 'mod+enter', group: 'general' },
  { id: 'choice', keys: 'a', group: 'chat' },
  { id: 'close', keys: 'escape', group: 'general' },
  // plain "/" (outside text fields): ⌘⇧A is taken by browsers' tab search
  { id: 'ask-agent', keys: '/', group: 'general' },
  // PLQ-407: tabs of private conversations (⌘T / ⌘W / ⌘1–9 belong to the browser)
  { id: 'tab-new', keys: 'mod+alt+t', group: 'chat' },
  { id: 'tab-close', keys: 'mod+alt+w', group: 'chat' },
  { id: 'tab-switch', keys: 'mod+alt+1', group: 'chat' },
  // idea U4: the Notice Island at the top of the window (⌥N types "˜" on macOS: matched by the key)
  { id: 'notice-island', keys: 'mod+alt+n', group: 'general' },
] as const satisfies readonly ShortcutDef[];

export type ShortcutId = ShellShortcutId | (typeof OTHER_SHORTCUTS)[number]['id'];

/** what a shortcut does, in the active language */
export function shortcutLabel(id: ShortcutId): string {
  return libMessages.t(`shortcut.${id}`);
}

export function shortcutGroupLabel(group: ShortcutGroup): string {
  return libMessages.t(`shortcut.group.${group}`);
}

export function detectMac(nav: Pick<Navigator, 'platform' | 'userAgent'> | undefined = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  if (!nav) return false;
  const uaPlatform = (nav as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  return /mac|iphone|ipad|ipod/i.test(uaPlatform || nav.platform || nav.userAgent || '');
}

interface ParsedShortcut {
  mod: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

function parse(keys: string): ParsedShortcut {
  const parts = keys.toLowerCase().split('+');
  const key = parts.pop() ?? '';
  return { mod: parts.includes('mod'), shift: parts.includes('shift'), alt: parts.includes('alt'), key };
}

/** key names → KeyboardEvent.code, so layouts with other letters still match */
const CODE_OF: Record<string, string> = {
  k: 'KeyK',
  j: 'KeyJ',
  '/': 'Slash',
  '\\': 'Backslash',
  s: 'KeyS',
  // ⌥ changes the typed character on macOS (⌥T = †), so tab shortcuts match the physical key
  t: 'KeyT',
  w: 'KeyW',
  n: 'KeyN',
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [String(i + 1), `Digit${i + 1}`])),
};

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** Does the event match `keys` (e.g. `mod+shift+k`)? Modifiers must match exactly. */
export function matchesShortcut(e: KeyLike, keys: string, isMac: boolean): boolean {
  const s = parse(keys);
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const otherMod = isMac ? e.ctrlKey : e.metaKey;
  if (mod !== s.mod || otherMod || e.altKey !== s.alt) return false;
  // "/" needs Shift on some layouts; don't insist on it being up
  if (s.key !== '/' && e.shiftKey !== s.shift) return false;
  const key = e.key.toLowerCase();
  if (key === s.key) return true;
  const code = CODE_OF[s.key];
  return code !== undefined && e.code === code;
}

const MAC_SYMBOL: Record<string, string> = { mod: '⌘', shift: '⇧', alt: '⌥' };
const OTHER_NAME: Record<string, string> = { mod: 'Ctrl', shift: 'Shift', alt: 'Alt' };
const KEY_NAME: Record<string, string> = { arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', escape: 'Esc', enter: 'Enter' };

/** Key caps for display: `mod+shift+k` → ['⌘', '⇧', 'K'] on macOS, ['Ctrl', 'Shift', 'K'] elsewhere. */
export function shortcutKeys(keys: string, isMac: boolean): string[] {
  return keys
    .toLowerCase()
    .split('+')
    .map((part) => (isMac ? MAC_SYMBOL[part] : OTHER_NAME[part]) ?? KEY_NAME[part] ?? (part.length === 1 ? part.toUpperCase() : part));
}

/** Single string label: `⌘⇧K` / `Ctrl+Shift+K`. */
export function formatShortcut(keys: string, isMac: boolean): string {
  return shortcutKeys(keys, isMac).join(isMac ? '' : '+');
}

/**
 * Is focus inside something that types text: an input that takes text, a textarea, a select, a
 * contenteditable region or an ARIA text box (`role="textbox"` / `"searchbox"`)? Single-key
 * shortcuts must leave such events alone.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  // `isContentEditable` also covers descendants of an editing host; the attribute check is the
  // fallback for environments without it (jsdom)
  const host = target.closest('[contenteditable]');
  if (host && host.getAttribute('contenteditable') !== 'false') return true;
  if (target.closest('[role="textbox"], [role="searchbox"]')) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden'].includes(type);
  }
  return false;
}

/**
 * Is the key press part of an IME composition (Japanese, Chinese, dead keys and so on)? WebKit
 * sends the keydown that starts a composition with `keyCode` 229 before `isComposing` turns true.
 */
export function isComposingEvent(e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return e.isComposing || e.keyCode === 229;
}

/** Typing text (in a field or through an IME)? Shortcuts without a modifier must not act then. */
export function isTypingEvent(e: Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'target'>): boolean {
  return isComposingEvent(e) || isEditableTarget(e.target);
}

/** A field where Backspace really deletes text: editable, not read-only, not disabled. */
function deletesText(target: EventTarget | null): boolean {
  if (!isEditableTarget(target)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled;
  return true;
}

/**
 * PLQ-496: WebKit (Safari and WKWebView, the macOS desktop app's webview) still has the legacy
 * default action "Backspace = Back" (and Shift+Backspace = Forward) whenever the key does not land
 * in a text field. In the single-page app that moves through the router history, i.e. switches the
 * view. In Hive5 Backspace only ever deletes text, so its default action is cancelled everywhere
 * else (buttons, links, sidebar rows, the page itself, a read-only field). Keydown handlers still
 * receive the event (e.g. the workflow editor deletes the selected node on Backspace).
 */
export function shouldCancelBackspace(e: Pick<KeyboardEvent, 'key' | 'target' | 'defaultPrevented'>): boolean {
  return e.key === 'Backspace' && !e.defaultPrevented && !deletesText(e.target);
}

/** Install the Backspace guard (capture phase: a handler that stops propagation can't skip it). */
export function installBackspaceGuard(win: Window = window): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (shouldCancelBackspace(e)) e.preventDefault();
  };
  win.addEventListener('keydown', onKey, true);
  return () => win.removeEventListener('keydown', onKey, true);
}

/** Does the editable element hold text (Esc then belongs to it, not to "mark as read")? */
export function editableHasText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return (target.textContent ?? '').trim() !== '';
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value !== '';
  return false;
}

/** Is a modal (dialog, sheet, menu) open? Global shortcuts like Esc must not act then. */
export function isModalOpen(doc: Document = document): boolean {
  return doc.querySelector('[aria-modal="true"], [role="menu"]') !== null;
}
