import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { emptyDraft, type Draft } from './logic';

vi.mock('./api', () => ({}));
const toastError = vi.fn();
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: (...a: unknown[]) => toastError(...a), warning: vi.fn(), success: vi.fn() } }));

const { FilterEditor } = await import('./AutomationEditor');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Harness({ filterJson }: { filterJson: string }) {
  const [draft, setDraft] = useState<Draft>({ ...emptyDraft('u1'), triggerKind: 'event', filterJson });
  return (
    <>
      <FilterEditor draft={draft} update={(patch) => setDraft((d) => ({ ...d, ...patch }))} error={undefined} variables={[]} />
      <output data-testid="mode">{draft.filterJson === null ? 'rows' : 'json'}</output>
    </>
  );
}

describe('FilterEditor', () => {
  it('keeps invalid JSON in the field and says why at the field when switching to the list', () => {
    render(<Harness filterJson="{bad" />);
    fireEvent.click(screen.getByRole('button', { name: 'Lista warunków' }));
    expect(screen.getByText('Niepoprawny JSON filtra')).toBeTruthy();
    expect(screen.getByLabelText('Filtr (JSON)').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId('mode').textContent).toBe('json');
    expect(toastError).not.toHaveBeenCalled();
  });

  it('rejects JSON that is not an object and clears the message on edit', () => {
    render(<Harness filterJson='["issue.level"]' />);
    fireEvent.click(screen.getByRole('button', { name: 'Lista warunków' }));
    expect(screen.getByText('Filtr musi być obiektem JSON')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filtr (JSON)'), { target: { value: '{"issue.level": "error"}' } });
    expect(screen.queryByText('Filtr musi być obiektem JSON')).toBeNull();
  });

  it('switches a valid JSON object back to the list of conditions', () => {
    render(<Harness filterJson='{"issue.level": "error"}' />);
    fireEvent.click(screen.getByRole('button', { name: 'Lista warunków' }));
    expect(screen.getByTestId('mode').textContent).toBe('rows');
    expect(screen.getByDisplayValue('issue.level')).toBeTruthy();
  });
});
