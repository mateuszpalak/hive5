import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ItemIcon } from './components';
import { IconPicker } from './IconPicker';
import { ITEM_ICON_KEYS, isItemIconKey, itemIconGlyph } from './item-icons';

afterEach(cleanup);

describe('Marketplace item icons (D113)', () => {
  it('knows its stroke icons and nothing else', () => {
    for (const key of ITEM_ICON_KEYS) {
      expect(isItemIconKey(key)).toBe(true);
      expect(key.length).toBeLessThanOrEqual(16);
    }
    expect(isItemIconKey('🧩')).toBe(false);
    expect(itemIconGlyph('https://example.com/a.png')).toBeNull();
  });

  it('draws the picked icon instead of the kind icon', () => {
    const picked = render(<ItemIcon kind="skill" icon="database" slug="sql" />).container.innerHTML;
    cleanup();
    const plain = render(<ItemIcon kind="skill" icon={null} slug="sql" />).container.innerHTML;
    expect(picked).not.toEqual(plain);
    expect(picked).toContain('lucide-database');
  });

  it('an integration keeps its logo when its manifest names a stroke icon', () => {
    const sentry = render(<ItemIcon kind="app" icon="bug" slug="sentry" />).container.innerHTML;
    expect(sentry).toContain('aria-label="Sentry"');
    expect(sentry).not.toContain('lucide-bug');
  });

  it('a stored emoji falls back to the kind icon', () => {
    const emoji = render(<ItemIcon kind="guideline" icon="🧩" slug="notes" />).container;
    expect(emoji.textContent).toBe('');
    expect(emoji.innerHTML).toContain('lucide-scroll-text');
  });

  it('the picker offers the kind default and the stroke icons, never emoji', () => {
    const onChange = vi.fn();
    render(<IconPicker kind="skill" value="🧩" onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: /Ikona/ });
    expect(trigger.textContent).not.toContain('🧩');
    fireEvent.click(trigger);
    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(ITEM_ICON_KEYS.length + 1);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Baza danych' }));
    expect(onChange).toHaveBeenCalledWith('database');
  });
});
