import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MessageSquare } from 'lucide-react';
import type { NavItem } from '@/module-api';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/chat/c1' } }),
}));
vi.mock('@/app/session', () => ({ useSession: () => ({ user: { id: 'me' } }) }));
vi.mock('@/app/modules', () => ({ rightSidebarSections: [] }));
vi.mock('@/shell', async () => {
  const panel = await import('@/app/right-panel');
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
    ...panel,
    PersonProfileCard: ({ userId, fullProfileLabel }: { userId: string; fullProfileLabel?: string }) => (
      <div>
        <p>Karta osoby {userId}</p>
        <button type="button">{fullProfileLabel}</button>
      </div>
    ),
    slotEntries: (name: string) =>
      name === 'profile.agent' ? [{ id: 'agents.profile', order: 10, moduleId: 'agents', component: ({ agentId }: { agentId: string }) => <p>Profil agenta {agentId}</p> }] : [],
  };
});

import { resetRightPanelState } from '@/app/right-panel';
import { RightSidebar } from '@/app/RightSidebar';
import { ChatProfileLink } from './components/ProfileLink';
import { ChatRightPanel, type ChatPanelOptions } from './components/ChatRightPanel';
import { closeChatProfile, isPlainClick, profileHref } from './profile-panel';

const CHAT: NavItem = { to: '/chat', label: 'Czat', icon: MessageSquare, order: 0 };
const OPTIONS: ChatPanelOptions = { title: 'Opcje rozmowy', content: <p>Opcje kanału</p> };

function mockViewport(desktop: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: desktop, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
}

function Chat({ channelId = 'c1', options = null }: { channelId?: string; options?: ChatPanelOptions | null }) {
  return (
    <>
      <p>Wiadomości rozmowy</p>
      <ChatProfileLink target={{ kind: 'user', id: 'u-ala' }} name="Ala" labelled>
        Ala
      </ChatProfileLink>
      <ChatProfileLink target={{ kind: 'agent', id: 'a-bee' }} name="Recenzent">
        <span>avatar</span>
      </ChatProfileLink>
      <ChatRightPanel channelId={channelId} options={options} />
      <RightSidebar section={CHAT} />
    </>
  );
}

afterEach(() => {
  act(() => closeChatProfile());
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetRightPanelState();
  navigate.mockReset();
});

describe('chat profile in the right sidebar (PLQ-463)', () => {
  it('a plain click opens the closed sidebar with the person profile and keeps the conversation', () => {
    mockViewport(true);
    render(<Chat />);
    const link = screen.getByRole('link', { name: 'Ala' });
    expect(link.getAttribute('href')).toBe('/people/u-ala');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => void link.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Profil' })).toBeTruthy();
    expect(screen.getByText('Karta osoby u-ala')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Otwórz pełny profil' })).toBeTruthy();
    expect(screen.getByText('Wiadomości rozmowy')).toBeTruthy();
    expect(localStorage.getItem('hive.rightSidebar.open.me')).toBe('1');
    expect(link.hasAttribute('data-current')).toBe(true);
  });

  it('Cmd/Ctrl-click, Shift-click and middle click keep the link: the full page in a new view', () => {
    mockViewport(true);
    render(<Chat />);
    const link = screen.getByRole('link', { name: 'Ala' });
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      act(() => void link.dispatchEvent(click));
      expect(click.defaultPrevented).toBe(false);
    }
    expect(screen.queryByText('Karta osoby u-ala')).toBeNull();
    expect(isPlainClick({ button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })).toBe(false);
    expect(profileHref({ kind: 'agent', id: 'a-bee' })).toBe('/agents/a-bee');
  });

  it('an agent opens the agents module profile block through the slot', () => {
    mockViewport(true);
    render(<Chat />);
    fireEvent.click(screen.getByRole('link', { name: 'Profil: Recenzent' }));
    expect(screen.getByRole('heading', { name: 'Profil agenta' })).toBeTruthy();
    expect(screen.getByText('Profil agenta a-bee')).toBeTruthy();
  });

  it('the profile sits on top of the conversation options: „Wróć” and Esc go back, focus returns to the name', () => {
    mockViewport(true);
    render(<Chat options={OPTIONS} />);
    const link = screen.getByRole('link', { name: 'Ala' });
    fireEvent.click(link);
    expect(screen.queryByText('Opcje kanału')).toBeNull();
    const region = screen.getByRole('region');
    expect(document.activeElement).toBe(region);

    fireEvent.keyDown(region, { key: 'Escape' });
    expect(screen.getByText('Opcje kanału')).toBeTruthy();
    expect(screen.queryByText('Karta osoby u-ala')).toBeNull();
    // Esc only left the profile: the sidebar is still open
    expect(localStorage.getItem('hive.rightSidebar.open.me')).toBe('1');
    expect(document.activeElement).toBe(link);

    fireEvent.click(link);
    fireEvent.click(screen.getByRole('button', { name: 'Wróć: Opcje rozmowy' }));
    expect(screen.getByText('Opcje kanału')).toBeTruthy();
  });

  it('without options of its own, there is no „Wróć” and Esc closes the sidebar', () => {
    mockViewport(true);
    render(<Chat />);
    fireEvent.click(screen.getByRole('link', { name: 'Ala' }));
    expect(screen.queryByRole('button', { name: /Wróć/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Escape' });
    expect(localStorage.getItem('hive.rightSidebar.open.me')).toBeNull();
    expect(screen.queryByText('Karta osoby u-ala')).toBeNull();
  });

  it('closing the sidebar or switching the channel forgets the profile', () => {
    mockViewport(true);
    const view = render(<Chat options={OPTIONS} />);
    fireEvent.click(screen.getByRole('link', { name: 'Ala' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zamknij panel' }));
    fireEvent.click(screen.getByRole('link', { name: 'Profil: Recenzent' }));
    expect(screen.getByText('Profil agenta a-bee')).toBeTruthy();
    view.rerender(<Chat channelId="c2" options={OPTIONS} />);
    expect(screen.queryByText('Profil agenta a-bee')).toBeNull();
    expect(screen.getByText('Opcje kanału')).toBeTruthy();
  });

  it('phones: the profile opens in the sheet', () => {
    mockViewport(false);
    render(<Chat />);
    fireEvent.click(screen.getByRole('link', { name: 'Ala' }));
    const sheet = screen.getByRole('dialog');
    expect(sheet.textContent).toContain('Karta osoby u-ala');
    // the sheet stays a sheet: Esc goes back out of the profile (no options here → the sheet closes)
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
