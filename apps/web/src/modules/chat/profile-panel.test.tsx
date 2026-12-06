import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Dialog } from '@/ui';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/chat/c1' } }),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  PersonProfileCard: ({ userId, fullProfileLabel }: { userId: string; fullProfileLabel?: string }) => (
    <div>
      <p>Karta osoby {userId}</p>
      <button type="button">{fullProfileLabel}</button>
    </div>
  ),
  slotEntries: (name: string) =>
    name === 'profile.agent' ? [{ id: 'agents.profile', order: 10, moduleId: 'agents', component: ({ agentId }: { agentId: string }) => <p>Profil agenta {agentId}</p> }] : [],
}));

import { ChatProfileLink } from './components/ProfileLink';
import { ChatProfileDialog } from './components/ChatProfileDialog';
import { closeChatProfile, isPlainClick, profileHref } from './profile-panel';

function Chat({ channelId = 'c1', options = false }: { channelId?: string; options?: boolean }) {
  return (
    <>
      <p>Wiadomości rozmowy</p>
      <ChatProfileLink target={{ kind: 'user', id: 'u-ala' }} name="Ala" labelled>
        Ala
      </ChatProfileLink>
      <ChatProfileLink target={{ kind: 'agent', id: 'a-bee' }} name="Recenzent">
        <span>avatar</span>
      </ChatProfileLink>
      {/* the conversation's details dialog with a member in it (the profile stacks on top) */}
      <Dialog open={options} onClose={() => {}} title="Ustawienia kanału">
        <ChatProfileLink target={{ kind: 'user', id: 'u-bob' }} name="Bob" labelled>
          Bob
        </ChatProfileLink>
      </Dialog>
      <ChatProfileDialog resetKey={channelId} />
    </>
  );
}

afterEach(() => {
  act(() => closeChatProfile());
  cleanup();
  navigate.mockReset();
});

describe('chat profile dialog (PLQ-463, D61)', () => {
  it('a plain click opens the person profile in a dialog and keeps the conversation', () => {
    render(<Chat />);
    const link = screen.getByRole('link', { name: 'Ala' });
    expect(link.getAttribute('href')).toBe('/people/u-ala');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => void link.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Profil' });
    expect(within(dialog).getByText('Karta osoby u-ala')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Otwórz pełny profil' })).toBeTruthy();
    expect(screen.getByText('Wiadomości rozmowy')).toBeTruthy();
    expect(link.hasAttribute('data-current')).toBe(true);
  });

  it('Cmd/Ctrl-click, Shift-click and middle click keep the link: the full page in a new view', () => {
    render(<Chat />);
    const link = screen.getByRole('link', { name: 'Ala' });
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      act(() => void link.dispatchEvent(click));
      expect(click.defaultPrevented).toBe(false);
    }
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isPlainClick({ button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })).toBe(false);
    expect(profileHref({ kind: 'agent', id: 'a-bee' })).toBe('/agents/a-bee');
  });

  it('an agent opens the agents module profile block through the `profile.agent` slot', () => {
    render(<Chat />);
    fireEvent.click(screen.getByRole('link', { name: 'Profil: Recenzent' }));
    expect(within(screen.getByRole('dialog', { name: 'Profil agenta' })).getByText('Profil agenta a-bee')).toBeTruthy();
  });

  it('Esc closes the profile and gives focus back to the name', () => {
    render(<Chat />);
    const link = screen.getByRole('link', { name: 'Ala' });
    link.focus();
    fireEvent.click(link);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(link);
  });

  it('opened from the details dialog, it stacks on top and Esc goes back to the details', () => {
    render(<Chat options />);
    fireEvent.click(screen.getByRole('link', { name: 'Bob' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(2);
    expect(screen.getByText('Karta osoby u-bob')).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByText('Karta osoby u-bob')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Ustawienia kanału' })).toBeTruthy();
  });

  it('switching the channel forgets the profile', () => {
    const view = render(<Chat />);
    fireEvent.click(screen.getByRole('link', { name: 'Profil: Recenzent' }));
    expect(screen.getByText('Profil agenta a-bee')).toBeTruthy();
    view.rerender(<Chat channelId="c2" />);
    expect(screen.queryByText('Profil agenta a-bee')).toBeNull();
  });
});
