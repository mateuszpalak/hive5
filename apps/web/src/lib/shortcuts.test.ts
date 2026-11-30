import { afterEach, describe, expect, it } from 'vitest';
import {
  detectMac,
  editableHasText,
  formatShortcut,
  installBackspaceGuard,
  isComposingEvent,
  isEditableTarget,
  isTypingEvent,
  matchesShortcut,
  shortcutKeys,
  shouldCancelBackspace,
} from './shortcuts';

const key = (k: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}, code = '') => ({
  key: k,
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe('matchesShortcut', () => {
  it('maps mod to ⌘ on macOS and Ctrl elsewhere', () => {
    expect(matchesShortcut(key('k', { metaKey: true }), 'mod+k', true)).toBe(true);
    expect(matchesShortcut(key('k', { ctrlKey: true }), 'mod+k', true)).toBe(false);
    expect(matchesShortcut(key('k', { ctrlKey: true }), 'mod+k', false)).toBe(true);
    expect(matchesShortcut(key('k', { metaKey: true }), 'mod+k', false)).toBe(false);
  });

  it('requires exact shift/alt and falls back to the physical key', () => {
    expect(matchesShortcut(key('K', { metaKey: true, shiftKey: true }), 'mod+shift+k', true)).toBe(true);
    expect(matchesShortcut(key('K', { metaKey: true, shiftKey: true }), 'mod+k', true)).toBe(false);
    expect(matchesShortcut(key('л', { ctrlKey: true }, 'KeyK'), 'mod+k', false)).toBe(true);
    expect(matchesShortcut(key('ArrowUp', { altKey: true }), 'alt+arrowup', true)).toBe(true);
    expect(matchesShortcut(key('ArrowUp'), 'alt+arrowup', true)).toBe(false);
    expect(matchesShortcut(key('Escape'), 'escape', false)).toBe(true);
    expect(matchesShortcut(key('Escape', { ctrlKey: true }), 'escape', false)).toBe(false);
  });

  it('accepts ⌘/ with or without shift (layouts where / needs Shift)', () => {
    expect(matchesShortcut(key('/', { metaKey: true }), 'mod+/', true)).toBe(true);
    expect(matchesShortcut(key('/', { ctrlKey: true, shiftKey: true }), 'mod+/', false)).toBe(true);
    expect(matchesShortcut(key('?', { ctrlKey: true, shiftKey: true }, 'Slash'), 'mod+/', false)).toBe(true);
  });
});

describe('display', () => {
  it('formats for macOS and others', () => {
    expect(shortcutKeys('mod+shift+k', true)).toEqual(['⌘', '⇧', 'K']);
    expect(formatShortcut('mod+shift+k', false)).toBe('Ctrl+Shift+K');
    expect(formatShortcut('alt+arrowdown', true)).toBe('⌥↓');
    expect(formatShortcut('alt+arrowdown', false)).toBe('Alt+↓');
    expect(formatShortcut('escape', false)).toBe('Esc');
  });

  it('detects macOS', () => {
    expect(detectMac({ platform: 'MacIntel', userAgent: '' })).toBe(true);
    expect(detectMac({ platform: '', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' })).toBe(true);
    expect(detectMac({ platform: 'Linux x86_64', userAgent: 'X11' })).toBe(false);
    expect(detectMac({ platform: 'Win32', userAgent: 'Windows NT' })).toBe(false);
  });
});

describe('editable targets', () => {
  it('recognizes inputs and their content', () => {
    const input = document.createElement('input');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    const div = document.createElement('div');
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(checkbox)).toBe(false);
    expect(isEditableTarget(div)).toBe(false);
    expect(isEditableTarget(document.createElement('textarea'))).toBe(true);
    expect(editableHasText(input)).toBe(false);
    input.value = 'abc';
    expect(editableHasText(input)).toBe(true);
  });
});

describe('typing (PLQ-496)', () => {
  it('counts contenteditable descendants, ARIA text boxes and select as editable', () => {
    const host = document.createElement('div');
    host.setAttribute('contenteditable', 'true');
    const inner = document.createElement('span');
    host.append(inner);
    const off = document.createElement('div');
    off.setAttribute('contenteditable', 'false');
    const textbox = document.createElement('div');
    textbox.setAttribute('role', 'textbox');
    const search = document.createElement('div');
    search.setAttribute('role', 'searchbox');
    const button = document.createElement('button');
    const link = document.createElement('a');
    link.href = '/x';
    expect(isEditableTarget(inner)).toBe(true);
    expect(isEditableTarget(off)).toBe(false);
    expect(isEditableTarget(textbox)).toBe(true);
    expect(isEditableTarget(search)).toBe(true);
    expect(isEditableTarget(document.createElement('select'))).toBe(true);
    expect(isEditableTarget(button)).toBe(false);
    expect(isEditableTarget(link)).toBe(false);
    expect(isEditableTarget(document.body)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('treats IME composition as typing, also on the first keydown (keyCode 229)', () => {
    expect(isComposingEvent({ isComposing: true, keyCode: 0 })).toBe(true);
    expect(isComposingEvent({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isComposingEvent({ isComposing: false, keyCode: 65 })).toBe(false);
    expect(isTypingEvent({ isComposing: false, keyCode: 65, target: document.createElement('textarea') })).toBe(true);
    expect(isTypingEvent({ isComposing: false, keyCode: 65, target: document.body })).toBe(false);
  });
});

describe('Backspace never navigates (PLQ-496)', () => {
  const bs = (target: EventTarget | null, defaultPrevented = false) => ({ key: 'Backspace', target, defaultPrevented });

  it('cancels Backspace outside text fields and leaves it to the fields that delete text', () => {
    const input = document.createElement('input');
    const readOnly = document.createElement('input');
    readOnly.readOnly = true;
    const disabled = document.createElement('textarea');
    disabled.disabled = true;
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    expect(shouldCancelBackspace(bs(document.body))).toBe(true);
    expect(shouldCancelBackspace(bs(document.createElement('button')))).toBe(true);
    expect(shouldCancelBackspace(bs(document.createElement('a')))).toBe(true);
    expect(shouldCancelBackspace(bs(checkbox))).toBe(true);
    expect(shouldCancelBackspace(bs(readOnly))).toBe(true);
    expect(shouldCancelBackspace(bs(disabled))).toBe(true);
    expect(shouldCancelBackspace(bs(input))).toBe(false);
    expect(shouldCancelBackspace(bs(document.createElement('textarea')))).toBe(false);
    expect(shouldCancelBackspace(bs(editor))).toBe(false);
    expect(shouldCancelBackspace(bs(document.body, true))).toBe(false);
    expect(shouldCancelBackspace({ key: 'Delete', target: document.body, defaultPrevented: false })).toBe(false);
  });

  let uninstall: (() => void) | undefined;
  afterEach(() => {
    uninstall?.();
    uninstall = undefined;
    document.body.innerHTML = '';
  });

  const press = (target: Element, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };

  it('prevents the default action on a focused button, a sidebar link and the page, also with Shift', () => {
    uninstall = installBackspaceGuard(window);
    const button = document.createElement('button');
    const link = document.createElement('a');
    link.href = '/tasks';
    link.setAttribute('data-nav-item', '');
    document.body.append(button, link);
    expect(press(button).defaultPrevented).toBe(true);
    expect(press(link).defaultPrevented).toBe(true);
    expect(press(document.body).defaultPrevented).toBe(true);
    expect(press(document.body, { shiftKey: true }).defaultPrevented).toBe(true);
  });

  it('runs before handlers that stop propagation, and still lets them see the key', () => {
    uninstall = installBackspaceGuard(window);
    const row = document.createElement('div');
    row.tabIndex = 0;
    document.body.append(row);
    let seen = 0;
    row.addEventListener('keydown', (e) => {
      seen++;
      e.stopPropagation();
    });
    expect(press(row).defaultPrevented).toBe(true);
    expect(seen).toBe(1);
  });

  it('keeps Backspace deleting text in inputs, textareas and dialogs', () => {
    uninstall = installBackspaceGuard(window);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const input = document.createElement('input');
    const area = document.createElement('textarea');
    dialog.append(input, area);
    document.body.append(dialog);
    expect(press(input).defaultPrevented).toBe(false);
    expect(press(area).defaultPrevented).toBe(false);
    expect(press(input, { isComposing: true }).defaultPrevented).toBe(false);
  });

  it('can be uninstalled', () => {
    installBackspaceGuard(window)();
    expect(press(document.body).defaultPrevented).toBe(false);
  });
});
