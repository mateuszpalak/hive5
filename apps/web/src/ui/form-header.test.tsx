import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FormHeader, shortcutTooltip } from './FormHeader';

afterEach(cleanup);

/** D63: one header for every full-page create / edit form. */
describe('FormHeader', () => {
  it('draws back, Cancel and exactly one primary, in that order; back and Cancel both leave', () => {
    const onCancel = vi.fn();
    render(
      <>
        <FormHeader title="Edytuj" onCancel={onCancel} primary={{ label: 'Zapisz', form: 'f' }} />
        <form id="f" />
      </>,
    );
    const header = document.querySelector('[data-form-header]') as HTMLElement;
    const buttons = within(header).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Wstecz', 'Anuluj', 'Zapisz']);
    const primary = screen.getByRole('button', { name: 'Zapisz' });
    expect(primary.getAttribute('type')).toBe('submit');
    expect(primary.getAttribute('form')).toBe('f');
    expect(header.querySelectorAll('[data-form-primary]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Wstecz' }));
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('puts destructive actions in the "…" menu, never next to the primary', async () => {
    const onDelete = vi.fn();
    render(<FormHeader title="Edytuj" onCancel={() => {}} primary={{ label: 'Zapisz' }} more={[{ label: 'Usuń', danger: true, onSelect: onDelete }]} />);
    expect(screen.queryByRole('button', { name: 'Usuń' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Więcej akcji' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Usuń' }));
    expect(onDelete).toHaveBeenCalled();
  });

  it('shows a shortcut only in the primary tooltip, as ⌘ on macOS and Ctrl elsewhere', () => {
    render(<FormHeader title="Nowy dokument" onCancel={() => {}} primary={{ label: 'Zapisz', shortcut: 'mod+s' }} />);
    const header = document.querySelector('[data-form-header]') as HTMLElement;
    expect(header.textContent).not.toMatch(/Ctrl|⌘/);
    expect(screen.getByRole('button', { name: 'Zapisz' }).getAttribute('title')).toMatch(/^Zapisz \((⌘S|Ctrl\+S)\)$/);
    expect(shortcutTooltip('Zapisz', 'mod+s', true)).toBe('Zapisz (⌘S)');
    expect(shortcutTooltip('Zapisz', 'mod+s', false)).toBe('Zapisz (Ctrl+S)');
    expect(shortcutTooltip('Zapisz', undefined)).toBeUndefined();
  });

  it('keeps the primary disabled when told (an edit with nothing changed)', () => {
    render(<FormHeader title="Edytuj" onCancel={() => {}} primary={{ label: 'Zapisz', disabled: true }} />);
    expect((screen.getByRole('button', { name: 'Zapisz' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
