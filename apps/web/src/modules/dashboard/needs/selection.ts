import { isTypingEvent, nextInQueue, queueAfter } from '@/shell';

export type NeedsKeyAction = 'next' | 'previous' | 'open' | 'back';

type KeyInput = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'target' | 'isComposing' | 'keyCode'>;

const INTERACTIVE = 'button, a[href], summary, [role="button"], [role="menuitem"]';

function focusIsElsewhere(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || target.closest('[data-needs-row]')) return false;
  return target.closest(INTERACTIVE) !== null;
}

function rowUnderFocus(target: EventTarget | null): string | null {
  return target instanceof Element ? (target.closest<HTMLElement>('[data-needs-row]')?.dataset['needsRow'] ?? null) : null;
}

export function needsKeyAction(e: KeyInput, selected: string | null): NeedsKeyAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isTypingEvent(e)) return null;
  switch (e.key) {
    case 'j':
      return 'next';
    case 'k':
      return 'previous';
    case 'ArrowDown':
      return focusIsElsewhere(e.target) ? null : 'next';
    case 'ArrowUp':
      return focusIsElsewhere(e.target) ? null : 'previous';
    case 'o':
      return 'open';
    case 'Enter': {
      const row = rowUnderFocus(e.target);
      return focusIsElsewhere(e.target) || (row !== null && row !== selected) ? null : 'open';
    }
    case 'Escape':
      return 'back';
    default:
      return null;
  }
}

export function neighbour(keys: readonly string[], current: string | null, delta: 1 | -1): string | null {
  const at = current === null ? -1 : keys.indexOf(current);
  if (at < 0) return keys[0] ?? null;
  return keys[at + delta] ?? null;
}

export function shownItem(input: { asked: string | null; keys: readonly string[]; keysBefore: readonly string[]; sideBySide: boolean }): string | null {
  const { asked, keys, keysBefore, sideBySide } = input;
  if (asked !== null && keys.includes(asked)) return asked;
  if (asked !== null && keysBefore.includes(asked)) return nextInQueue(queueAfter(keysBefore, asked), keys);
  return sideBySide ? (keys[0] ?? null) : null;
}
