import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';

const CH = '11111111-1111-4111-8111-111111111111';
const OK = '22222222-2222-4222-8222-222222222222';
const SECRET = '44444444-4444-4444-8444-444444444444';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/plain-text')>('@/lib/plain-text')),
  useSession: () => ({ user: { id: 'u-me' }, org: { id: 'o1' } }),
  platform: { isNative: false },
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../api', () => ({
  chatKeys: { channel: (id: string) => ['chat', 'channel', id] },
  chatApi: {
    message: async (id: string) => {
      if (id !== OK) throw Object.assign(new Error('Brak dostępu'), { status: 403 });
      return {
        id: OK,
        channelId: CH,
        threadId: null,
        author: { kind: 'agent', id: 'agent-1' },
        body: 'Raport **gotowy**, szczegóły w wątku',
        mentions: [],
        reactions: [],
        attachments: [],
        replyCount: 0,
        metadata: {},
        editedAt: null,
        deletedAt: null,
        createdAt: '2026-11-28T10:00:00.000Z',
      };
    },
    channel: vi.fn(),
  },
}));
vi.mock('../hooks', () => ({
  useLookup: () => ({ actorName: () => 'Kodiak', userName: () => 'Ala', agentName: () => 'Kodiak' }),
  useDirectory: () => ({ data: { users: [], agents: [{ id: 'agent-1', slug: 'kodiak', name: 'Kodiak', avatar: null, role: '', status: 'idle' }] } }),
  useChannelSummary: () => ({ id: CH, kind: 'public', name: 'ogólny', isMember: true }),
  useConversations: () => ({ data: undefined, isSuccess: false }),
}));

import { MessageRef } from './MessageRef';
import { parsePermalink } from '../permalink';

function renderWith(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

afterEach(cleanup);

describe('MessageRef (U9)', () => {
  it('shows author, snippet and channel of a message I can read', async () => {
    renderWith(<MessageRef link={parsePermalink(`/chat/${CH}?message=${OK}`, 'http://localhost')!} />);
    const link = await screen.findByRole('link');
    expect(link.getAttribute('aria-label')).toBe('Wiadomość od Kodiak w #ogólny: Raport gotowy, szczegóły w wątku');
    expect(link.textContent).toContain('ogólny');
  });

  it('says „Wiadomość niedostępna” without any content when I have no access', async () => {
    renderWith(<MessageRef link={parsePermalink(`/chat/${CH}?message=${SECRET}`, 'http://localhost')!} />);
    expect(await screen.findByText('Wiadomość niedostępna')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
