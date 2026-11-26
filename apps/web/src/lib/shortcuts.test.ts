import { describe, expect, it } from 'vitest';
import { detectMac, editableHasText, formatShortcut, isEditableTarget, matchesShortcut, shortcutKeys } from './shortcuts';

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
