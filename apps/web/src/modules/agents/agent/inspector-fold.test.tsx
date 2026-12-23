import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));

import { InspectorFold } from './InspectorFold';

afterEach(cleanup);

describe('InspectorFold', () => {
  it('shows the current value while closed and the explanation only when open', () => {
    render(
      <InspectorFold title="Rules" summary={3} help="What rules do">
        <p>body</p>
      </InspectorFold>,
    );
    const header = screen.getByRole('button', { name: /Rules\s*3/ });
    expect(screen.queryByText('What rules do')).toBeNull();
    fireEvent.click(header);
    expect(screen.getByText('What rules do')).toBeTruthy();
    expect(screen.getByText('body')).toBeTruthy();
  });

  it('says an error or an empty list in the closed header', () => {
    render(
      <InspectorFold title="Rules" failed summary={3}>
        body
      </InspectorFold>,
    );
    expect(screen.getByText('Nie wczytano').closest('[data-tone="danger"]')).toBeTruthy();
    cleanup();
    render(
      <InspectorFold title="Rules" none summary={0}>
        body
      </InspectorFold>,
    );
    expect(screen.getByRole('button', { name: /Rules\s*Brak/ })).toBeTruthy();
  });
});
