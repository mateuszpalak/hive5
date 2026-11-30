/**
 * Keyboard shortcuts of the shell (PLAN §15.1 p.1). A shortcut is written as `mod+shift+k`:
 * `mod` is ⌘ on macOS/iOS and Ctrl elsewhere; `alt` is ⌥ on macOS.
 */

export interface ShortcutDef {
  id: string;
  keys: string;
  label: string;
  /** group in the help dialog */
  group: 'Nawigacja' | 'Czat' | 'Ogólne';
}

export const SHELL_SHORTCUTS = [
  { id: 'palette', keys: 'mod+k', label: 'Szybki przełącznik (kanały, osoby, zadania…)', group: 'Nawigacja' },
  { id: 'new-message', keys: 'mod+shift+k', label: 'Nowa wiadomość', group: 'Czat' },
  { id: 'prev-unread', keys: 'alt+arrowup', label: 'Poprzedni nieprzeczytany kanał', group: 'Nawigacja' },
  { id: 'next-unread', keys: 'alt+arrowdown', label: 'Następny nieprzeczytany kanał', group: 'Nawigacja' },
  // ⌘J / Ctrl+J (Chrome's downloads on Windows/Linux, Safari's "jump to selection"): taken over in the app
  { id: 'next-waiting', keys: 'mod+j', label: 'Następna rzecz czekająca na mnie (zgoda, wybór, plan, decyzja), po kolei, w kółko', group: 'Nawigacja' },
  { id: 'mark-read', keys: 'escape', label: 'Oznacz bieżący kanał jako przeczytany', group: 'Czat' },
  // ⌘B stays free for bold in text fields (and is Firefox's bookmarks sidebar)
  { id: 'toggle-sidebar', keys: 'mod+\\', label: 'Pokaż / ukryj panel boczny', group: 'Nawigacja' },
  // ⇧⌘\ is Safari's tab overview; ⌥⌘\ mirrors ⌘\ for the panel on the other side
  { id: 'toggle-right-panel', keys: 'mod+alt+\\', label: 'Pokaż / ukryj panel opcji po prawej (szczegóły, edycja, profil agenta)', group: 'Nawigacja' },
  { id: 'help', keys: 'mod+/', label: 'Lista skrótów klawiaturowych', group: 'Ogólne' },
] as const satisfies readonly ShortcutDef[];

export type ShellShortcutId = (typeof SHELL_SHORTCUTS)[number]['id'];

/** Shortcuts shown in the help dialog that are handled elsewhere (no global listener). */
export const OTHER_SHORTCUTS: readonly ShortcutDef[] = [
  { id: 'send', keys: 'enter', label: 'Wyślij wiadomość', group: 'Czat' },
  { id: 'newline', keys: 'shift+enter', label: 'Nowa linia w wiadomości', group: 'Czat' },
  { id: 'save', keys: 'mod+s', label: 'Zapisz (dokument wiedzy, workflow)', group: 'Ogólne' },
  { id: 'submit', keys: 'mod+enter', label: 'Wyślij komentarz lub formularz', group: 'Ogólne' },
  { id: 'choice', keys: 'a', label: 'Odpowiedz na kartę wyboru agenta (A–F, gdy karta jest zaznaczona albo ostatnia w rozmowie)', group: 'Czat' },
  { id: 'close', keys: 'escape', label: 'Zamknij okno lub panel', group: 'Ogólne' },
  // plain "/" (outside text fields): ⌘⇧A is taken by browsers' tab search
  { id: 'ask-agent', keys: '/', label: 'Pulpit: poproś agenta (kursor w polu na górze)', group: 'Ogólne' },
  // PLQ-407: tabs of private conversations (⌘T / ⌘W / ⌘1–9 belong to the browser)
  { id: 'tab-new', keys: 'mod+alt+t', label: 'Nowa rozmowa w wiadomości prywatnej (karta)', group: 'Czat' },
  { id: 'tab-close', keys: 'mod+alt+w', label: 'Zamknij kartę rozmowy', group: 'Czat' },
  { id: 'tab-switch', keys: 'mod+alt+1', label: 'Przejdź do karty rozmowy 1–9 (1 = Główna)', group: 'Czat' },
  // idea U4: the Notice Island at the top of the window (⌥N types "˜" on macOS: matched by the key)
  { id: 'notice-island', keys: 'mod+alt+n', label: 'Powiadomienie na górze okna: rozwiń i odpowiedz (Esc zwija, ←/→ kolejka)', group: 'Ogólne' },
];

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
  // "/" needs Shift on some layouts — don't insist on it being up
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

/** Is focus inside something that types text (input, textarea, contenteditable)? */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  return false;
}

/** Does the editable element hold text (Esc then belongs to it, not to "mark as read")? */
export function editableHasText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return (target.textContent ?? '').trim() !== '';
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value !== '';
  return false;
}

/** Is a modal (dialog, sheet, menu) open — global shortcuts like Esc must not act then? */
export function isModalOpen(doc: Document = document): boolean {
  return doc.querySelector('[aria-modal="true"], [role="menu"]') !== null;
}
