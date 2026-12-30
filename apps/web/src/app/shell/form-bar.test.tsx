import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { registerTopBarSlot } from '../top-bar-slots';
import { FormBar } from './PageBar';

const actionsRef = registerTopBarSlot('actions');

afterEach(cleanup);

it('an edit page has its "…" menu in the top bar, and on a phone next to the buttons (PLQ-981)', async () => {
  const onDelete = vi.fn();
  render(
    <>
      <div ref={actionsRef} data-testid="top-bar" />
      <FormBar title="Edytuj" onCancel={() => {}} primary={{ label: 'Zapisz' }} more={[{ label: 'Usuń', danger: true, onSelect: onDelete }]} />
    </>,
  );
  expect(screen.queryByRole('button', { name: 'Usuń' })).toBeNull();
  const form = document.querySelector('[data-form-header]') as HTMLElement;
  expect(within(form).getByRole('button', { name: 'Więcej akcji' }).closest('[data-page-menu="phone"]')?.className).toContain('md:hidden');
  fireEvent.click(within(screen.getByTestId('top-bar')).getByRole('button', { name: 'Więcej akcji' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Usuń' }));
  expect(onDelete).toHaveBeenCalled();
});

it('a page without more actions has no "…" menu', () => {
  render(<FormBar title="Nowy" onCancel={() => {}} primary={{ label: 'Utwórz' }} />);
  expect(screen.queryByRole('button', { name: 'Więcej akcji' })).toBeNull();
});
