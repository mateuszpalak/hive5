import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import type { TaskComment } from './types';

/** The "(edited)" marker on a comment goes through the tasks catalog (tests run in Polish by default). */

vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'u1' } }),
}));
const mutation = { mutate: vi.fn(), isPending: false };
vi.mock('./api', () => ({ useCommentMutations: () => ({ add: mutation, edit: mutation, remove: mutation }) }));
vi.mock('./parts', () => ({ ActorAvatar: () => null, SourceBadge: () => null, actorDisplayName: () => 'Ola', useActorLookup: () => ({}) }));

const { Comments } = await import('./TaskDrawer');

const comment = (over: Partial<TaskComment>): TaskComment => ({
  id: 'c1',
  taskId: 't1',
  author: { kind: 'system' },
  body: 'Hello',
  metadata: { author: 'Ola' },
  editedAt: null,
  createdAt: '2026-12-02T10:00:00.000Z',
  ...over,
});

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('comment edited marker', () => {
  it('shows "(edytowany)" in Polish and "(edited)" in English, only on an edited comment', () => {
    const edited = comment({ editedAt: '2026-12-02T11:00:00.000Z' });
    const { unmount } = render(<Comments taskId="t1" comments={[edited]} />);
    expect(screen.getByText('(edytowany)')).toBeTruthy();
    unmount();

    setLocalePreference('en');
    const second = render(<Comments taskId="t1" comments={[edited]} />);
    expect(screen.getByText('(edited)')).toBeTruthy();
    second.unmount();

    render(<Comments taskId="t1" comments={[comment({})]} />);
    expect(screen.queryByText('(edited)')).toBeNull();
  });
});
