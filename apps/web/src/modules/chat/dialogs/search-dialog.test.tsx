import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/** F6: search operators as chips in "Search messages". */

const search = vi.fn(async (_query: Record<string, string | undefined>, _limit?: number) => [] as unknown[]);

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/plain-text')>('@/lib/plain-text')),
  ...(await vi.importActual<typeof import('@/lib/search-chips')>('@/lib/search-chips')),
  ...(await vi.importActual<typeof import('@/lib/search-chips-ui')>('@/lib/search-chips-ui')),
  useSession: () => ({ user: { id: 'me' }, org: { id: 'org-1' } }),
  api: {},
}));
vi.mock('../api', () => ({
  chatKeys: { search: (org: string, q: unknown) => ['chat', 'search', org, q], directory: (o: string) => ['dir', o], channels: (o: string) => ['ch', o] },
  chatApi: { search: (q: Record<string, string | undefined>, limit?: number) => search(q, limit) },
}));
vi.mock('../hooks', () => ({
  useLookup: () => ({ actorName: () => 'Ktoś' }),
  useDirectory: () => ({
    data: {
      users: [
        { id: 'me', name: 'Ja Testowy', email: 'ja@acme.example', avatarUrl: null },
        { id: 'u2', name: 'Ala Kowalska', email: 'ala@acme.example', avatarUrl: null },
      ],
      agents: [{ id: 'a1', slug: 'reviewer', name: 'Recenzent', avatar: null, role: '', status: 'idle' }],
    },
  }),
  useChannels: () => ({ data: [{ id: 'c1', name: 'ogólny', kind: 'public', members: [] }] }),
}));

import { SearchDialog } from './SearchDialog';

beforeAll(() => {
  globalThis.requestAnimationFrame ??= ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)) as never;
});
afterEach(() => {
  cleanup();
  search.mockClear();
});

function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SearchDialog open onClose={() => {}} channelId="c1" channelLabel="#ogólny" />
    </QueryClientProvider>,
  );
  return screen.getByRole('combobox', { name: 'Szukaj w wiadomościach' }) as HTMLInputElement;
}

describe('SearchDialog operators', () => {
  it('autocompletes people with arrows + Enter, turns typed operators into chips and searches with them', async () => {
    const input = open();
    expect(screen.getByText('from:@osoba')).toBeTruthy(); // operator help on an empty field
    fireEvent.change(input, { target: { value: 'raport from:@' } });
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Ala Kowalska'), expect.stringContaining('Recenzent')]));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.change(input, { target: { value: 'raport from:@ala' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByLabelText('Usuń filtr Autor: Ala Kowalska')).toBeTruthy();
    expect(input.value).toBe('raport ');

    fireEvent.change(input, { target: { value: 'raport has:link "baza danych" ' } });
    expect(screen.getByLabelText('Usuń filtr Zawiera: link')).toBeTruthy();
    expect(input.value).toBe('raport "baza danych" ');
    await waitFor(() => expect(search).toHaveBeenLastCalledWith({ q: 'raport "baza danych"', from: 'user:u2', has: 'link' }, 50));

    // nothing found: the empty state offers removing a filter
    const remove = await screen.findAllByLabelText('Usuń filtr Zawiera: link');
    expect(screen.getByText(/Filtry mogą być zbyt wąskie/)).toBeTruthy();
    fireEvent.click(remove.at(-1)!);
    expect(screen.queryByLabelText('Usuń filtr Zawiera: link')).toBeNull();
  });

  it('Backspace in an empty field removes the last chip; the switch adds an in: chip; unknown operators are flagged', async () => {
    const input = open();
    fireEvent.change(input, { target: { value: 'is:wątek after:wczoraj ' } });
    expect(screen.getByLabelText('Usuń filtr Tylko: w wątkach')).toBeTruthy();
    expect(screen.getByLabelText('Usuń filtr Od: wczoraj')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.queryByLabelText('Usuń filtr Od: wczoraj')).toBeNull();
    expect(screen.getByLabelText('Usuń filtr Tylko: w wątkach')).toBeTruthy();

    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByLabelText('Usuń filtr W: #ogólny')).toBeTruthy();
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ in: 'c1', is: 'wątek' }), 50));

    fireEvent.change(input, { target: { value: 'from:@nikt ' } });
    expect(screen.getByRole('status').textContent).toContain('from:@nikt');
  });

  it('the Filters menu adds fixed filters and types operator stubs', async () => {
    const input = open();
    fireEvent.click(screen.getByRole('button', { name: /Filtry/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Obraz/ }));
    expect(screen.getByLabelText('Usuń filtr Zawiera: obraz')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Filtry/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Od dnia/ }));
    expect(input.value).toBe('after:');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('after:wczoraj')]));
  });
});
