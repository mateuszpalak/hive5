import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { IslandNotice } from '@/shell';

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: vi.fn() } }) }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'me' } }),
  useOrgMembers: () => ({ data: { members: [{ userId: 'u2', user: { name: 'Ala', email: 'a@x', avatarUrl: 'https://lh3.test/ala.jpg' } }] } }),
}));
vi.mock('./api', () => ({
  HANDOFF_STATUS: {},
  useDecideHandoff: () => ({ mutate: vi.fn(), isPending: false }),
  useHandoff: () => ({ data: { id: 'h1', requesterId: 'u2', requesterName: 'Ala' } }),
}));

const { HandoffNoticeAvatar } = await import('./notice');

afterEach(cleanup);

describe('handoff notice avatar (PLQ-633)', () => {
  it("shows the requester's photo", () => {
    const notice = { kind: 'handoff', link: '/team?handoff=h1' } as unknown as IslandNotice;
    const { container } = render(<HandoffNoticeAvatar notice={notice} onResolved={vi.fn()} />);
    expect(container.querySelector('img[alt="Ala"]')?.getAttribute('src')).toBe('https://lh3.test/ala.jpg');
  });
});
