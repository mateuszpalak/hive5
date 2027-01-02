import { libMessages } from './messages';

export type ShortcutGroup = 'navigation' | 'chat' | 'general';

export interface ShortcutDef {
  id: string;
  keys: string;
  group: ShortcutGroup;
}

export const SHELL_SHORTCUTS = [
  { id: 'palette', keys: 'mod+k', group: 'navigation' },
  { id: 'new-message', keys: 'mod+shift+k', group: 'chat' },
  { id: 'prev-unread', keys: 'alt+arrowup', group: 'navigation' },
  { id: 'next-unread', keys: 'alt+arrowdown', group: 'navigation' },
  { id: 'next-waiting', keys: 'mod+j', group: 'navigation' },
  { id: 'mark-read', keys: 'escape', group: 'chat' },
  { id: 'toggle-sidebar', keys: 'mod+\\', group: 'navigation' },
  { id: 'settings', keys: 'mod+,', group: 'general' },
  { id: 'help', keys: 'mod+/', group: 'general' },
] as const satisfies readonly ShortcutDef[];

export type ShellShortcutId = (typeof SHELL_SHORTCUTS)[number]['id'];

export const OTHER_SHORTCUTS = [
  { id: 'send', keys: 'enter', group: 'chat' },
  { id: 'newline', keys: 'shift+enter', group: 'chat' },
  { id: 'save', keys: 'mod+s', group: 'general' },
  { id: 'submit', keys: 'mod+enter', group: 'general' },
  { id: 'choice', keys: 'a', group: 'chat' },
  { id: 'close', keys: 'escape', group: 'general' },
  { id: 'ask-agent', keys: '/', group: 'general' },
  { id: 'needs-next', keys: 'j', group: 'general' },
  { id: 'needs-previous', keys: 'k', group: 'general' },
  { id: 'needs-open', keys: 'o', group: 'general' },
  { id: 'tab-new', keys: 'mod+alt+t', group: 'chat' },
  { id: 'tab-close', keys: 'mod+alt+w', group: 'chat' },
  { id: 'tab-switch', keys: 'mod+alt+1', group: 'chat' },
  { id: 'notice-island', keys: 'mod+alt+n', group: 'general' },
] as const satisfies readonly ShortcutDef[];

export type ShortcutId = ShellShortcutId | (typeof OTHER_SHORTCUTS)[number]['id'];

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

const CODE_OF: Record<string, string> = {
  k: 'KeyK',
  j: 'KeyJ',
  '/': 'Slash',
  '\\': 'Backslash',
  s: 'KeyS',
  t: 'KeyT',
  w: 'KeyW',
  n: 'KeyN',
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [String(i + 1), `Digit${i + 1}`])),
};

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

export function matchesShortcut(e: KeyLike, keys: string, isMac: boolean): boolean {
  const s = parse(keys);
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const otherMod = isMac ? e.ctrlKey : e.metaKey;
  if (mod !== s.mod || otherMod || e.altKey !== s.alt) return false;
  if (s.key !== '/' && e.shiftKey !== s.shift) return false;
  const key = e.key.toLowerCase();
  if (key === s.key) return true;
  const code = CODE_OF[s.key];
  return code !== undefined && e.code === code;
}

const MAC_SYMBOL: Record<string, string> = { mod: '⌘', shift: '⇧', alt: '⌥' };
const OTHER_NAME: Record<string, string> = { mod: 'Ctrl', shift: 'Shift', alt: 'Alt' };
const KEY_NAME: Record<string, string> = { arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', escape: 'Esc', enter: 'Enter' };

export function shortcutKeys(keys: string, isMac: boolean): string[] {
  return keys
    .toLowerCase()
    .split('+')
    .map((part) => (isMac ? MAC_SYMBOL[part] : OTHER_NAME[part]) ?? KEY_NAME[part] ?? (part.length === 1 ? part.toUpperCase() : part));
}

export function formatShortcut(keys: string, isMac: boolean): string {
  return shortcutKeys(keys, isMac).join(isMac ? '' : '+');
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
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

export function isComposingEvent(e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return e.isComposing || e.keyCode === 229;
}

export function isTypingEvent(e: Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'target'>): boolean {
  return isComposingEvent(e) || isEditableTarget(e.target);
}

function deletesText(target: EventTarget | null): boolean {
  if (!isEditableTarget(target)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled;
  return true;
}

export function shouldCancelBackspace(e: Pick<KeyboardEvent, 'key' | 'target' | 'defaultPrevented'>): boolean {
  return e.key === 'Backspace' && !e.defaultPrevented && !deletesText(e.target);
}

export function installBackspaceGuard(win: Window = window): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (shouldCancelBackspace(e)) e.preventDefault();
  };
  win.addEventListener('keydown', onKey, true);
  return () => win.removeEventListener('keydown', onKey, true);
}

export function editableHasText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return (target.textContent ?? '').trim() !== '';
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value !== '';
  return false;
}

export function isModalOpen(doc: Document = document): boolean {
  return doc.querySelector('[aria-modal="true"], [role="menu"]') !== null;
}
