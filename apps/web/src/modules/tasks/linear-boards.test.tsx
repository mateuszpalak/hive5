import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TaskBoard } from './types';

const update = vi.fn();
const create = vi.fn();

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ hasRole: () => true }),
}));
vi.mock('./api', () => ({
  useBoardMutations: () => ({
    update: { mutate: update, isPending: false },
    create: { mutate: create, isPending: false },
    reorder: { mutate: vi.fn(), isPending: false },
    remove: { mutate: vi.fn(), isPending: false },
  }),
}));
vi.mock('./repos', () => ({ useTaskRepos: () => [] }));

const { BoardsDialog, boardPatch } = await import('./boards');

afterEach(() => {
  cleanup();
  update.mockReset();
  create.mockReset();
});

const board = (over: Partial<TaskBoard> = {}): TaskBoard => ({
  id: 'b1',
  orgId: 'o',
  projectId: 'p',
  name: 'Główna',
  slug: 'glowna',
  description: '',
  team: null,
  position: 0,
  isDefault: true,
  defaultRepoIds: [],
  linearTeam: null,
  createdAt: '',
  updatedAt: '',
  ...over,
});

describe('Linear team on boards (PLQ-456)', () => {
  it('boardPatch sends only changed fields', () => {
    const b = board({ linearTeam: 'ENG' });
    expect(boardPatch(b, { name: 'Główna', team: '', linearTeam: 'ENG' })).toEqual({});
    expect(boardPatch(b, { name: 'Główna', team: '', linearTeam: ' ' })).toEqual({ linearTeam: null });
    const { linearTeam: _, ...old } = b;
    expect(boardPatch(old as TaskBoard, { name: 'Nowa', team: '', linearTeam: '' })).toEqual({ name: 'Nowa' });
  });

  it('edits and creates boards with a Linear team', () => {
    render(<BoardsDialog open onClose={() => {}} projectId="p" boards={[board()]} counts={{}} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Zespół Linear tablicy „Główna”' }), { target: { value: 'ENG' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz' }));
    expect(update).toHaveBeenCalledWith({ boardId: 'b1', patch: { linearTeam: 'ENG' } });

    fireEvent.change(screen.getByRole('textbox', { name: 'Nazwa' }), { target: { value: 'Płatności' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Zespół Linear' }), { target: { value: 'a b' } });
    expect(screen.getByText('Tylko litery, cyfry, „-” i „_”')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Dodaj tablicę' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Zespół Linear' }), { target: { value: 'PAY' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj tablicę' }));
    expect(create).toHaveBeenCalledWith({ name: 'Płatności', linearTeam: 'PAY' }, expect.anything());
  });
});
