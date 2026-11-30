import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Reminder } from '@hive/contracts';

const createReminder = vi.fn(async (body: Record<string, unknown>) => reminder({ note: String(body['note'] ?? '') }));
const snoozeReminder = vi.fn(async (_id: string, _when: unknown) => reminder({ snoozeCount: 1 }));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({ org: { id: 'org-1' } }), api: {} }));
vi.mock('../api', () => ({
  chatKeys: { remindersAll: (o: string) => ['chat', 'reminders', o] },
  chatApi: {
    createReminder: (b: Record<string, unknown>) => createReminder(b),
    snoozeReminder: (id: string, w: unknown) => snoozeReminder(id, w),
    updateReminder: vi.fn(async () => reminder({})),
  },
}));
const toastSuccess = vi.fn();
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: vi.fn(), success: (...a: unknown[]) => toastSuccess(...a), info: vi.fn() } }));

function reminder(extra: Partial<Reminder>): Reminder {
  return {
    id: 'r1',
    orgId: 'org-1',
    userId: 'u1',
    target: { kind: 'note' },
    note: '',
    remindAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: 'pending',
    snoozeCount: 0,
    firedAt: null,
    completedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...extra,
  };
}

import { openReminderDialog } from './hooks';
import { ReminderDialog } from './ReminderDialog';

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ReminderDialog />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  act(() => openReminderDialog(null));
  vi.clearAllMocks();
});

describe('ReminderDialog', () => {
  it('sets a reminder on a message with a preset in the local time zone', async () => {
    mount();
    act(() =>
      openReminderDialog({
        mode: 'message',
        message: {
          id: 'm1',
          channelId: 'c1',
          threadId: 't1',
          author: { kind: 'user', id: 'u2' },
          body: 'Przejrzyj PR',
          mentions: [],
          reactions: [],
          attachments: [],
          replyCount: 0,
          metadata: {},
          editedAt: null,
          deletedAt: null,
          createdAt: new Date().toISOString(),
        },
      }),
    );
    expect(screen.getByText('Przypomnij mi później')).toBeTruthy();
    expect(screen.getByText('Przejrzyj PR')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Jutro o 9:00/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Przypomnij' }));
    await waitFor(() => expect(createReminder).toHaveBeenCalled());
    expect(createReminder.mock.calls[0]![0]).toEqual({
      target: { kind: 'message', channelId: 'c1', messageId: 'm1', threadId: 't1' },
      note: '',
      preset: 'tomorrow',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });

  it('requires a note for note-only reminders and supports a custom date', async () => {
    mount();
    act(() => openReminderDialog({ mode: 'note' }));
    const save = screen.getByRole('button', { name: 'Przypomnij' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('O czym przypomnieć?'), { target: { value: 'Zadzwonić do klienta' } });
    fireEvent.click(screen.getByRole('radio', { name: /Własna data/ }));
    const local = new Date(Date.now() + 2 * 86_400_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const value = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T10:30`;
    fireEvent.change(screen.getByLabelText('Data i godzina'), { target: { value } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(createReminder).toHaveBeenCalled());
    const body = createReminder.mock.calls[0]![0];
    expect(body).toMatchObject({ target: { kind: 'note' }, note: 'Zadzwonić do klienta' });
    expect(new Date(body['remindAt'] as string).getMinutes()).toBe(30);
  });

  it('rejects a custom date in the past', () => {
    mount();
    act(() => openReminderDialog({ mode: 'note' }));
    fireEvent.change(screen.getByLabelText('O czym przypomnieć?'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('radio', { name: /Własna data/ }));
    fireEvent.change(screen.getByLabelText('Data i godzina'), { target: { value: '2020-01-01T10:00' } });
    expect(screen.getByText('Wybierz termin w przyszłości')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Przypomnij' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('snoozes an existing reminder', async () => {
    mount();
    act(() => openReminderDialog({ mode: 'snooze', reminder: reminder({ status: 'fired', note: 'stara' }) }));
    expect(screen.getByText('Odłóż przypomnienie')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Za 3 godziny/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Odłóż' }));
    await waitFor(() => expect(snoozeReminder).toHaveBeenCalledWith('r1', { preset: '3h', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
  });
});
