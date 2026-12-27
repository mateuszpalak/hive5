import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Sparkles } from 'lucide-react';
import { setLocalePreference } from '@/lib/i18n';
import type { Release } from './releases';

const h = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, updateSettings: vi.fn(async (_patch: Record<string, unknown>) => {}), pathname: '/chat' }));

vi.mock('../session', () => ({ useSession: () => ({ settings: h.settings, updateSettings: h.updateSettings }) }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: h.pathname, search: {}, hash: '' } }),
  Link: ({ children, to, ...rest }: { children: React.ReactNode; to: string } & Record<string, unknown>) => (
    <a {...rest} href={to}>
      {children}
    </a>
  ),
}));

import { WhatsNewHost } from './WhatsNew';
import { WhatsNewPage } from './WhatsNewPage';

const older: Release = {
  version: '0.0.5',
  date: '2026-11-20',
  title: '0.1.0.title',
  summary: '0.1.0.summary',
  highlights: [{ id: 'x', icon: Sparkles, title: '0.1.0.h.chat.title', body: '0.1.0.h.chat.body' }],
};

describe("What's new (D77)", () => {
  beforeEach(() => {
    h.settings = { lastSeenRelease: '0.0.1' };
    h.updateSettings.mockClear();
    h.pathname = '/chat';
  });
  afterEach(() => {
    cleanup();
    setLocalePreference('pl');
  });

  it('shows the dialog once after an update and marks the version seen on "Got it"', async () => {
    render(<WhatsNewHost version="0.1.0" />);
    const dialog = await screen.findByRole('dialog', { name: 'Witaj w Hive5' });
    expect(dialog.textContent).toContain('Wersja 0.1.0, 10 grudnia 2026');
    for (const title of ['Czat z ludźmi i agentami', 'Jeden agent dla całego zespołu', 'Zadania i workflow z akceptacją', 'Marketplace', 'Na komputerze i telefonie'])
      expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Wszystkie aktualizacje' }).getAttribute('href')).toBe('/whats-new');
    expect(h.updateSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Rozumiem' }));
    expect(h.updateSettings).toHaveBeenCalledWith({ lastSeenRelease: '0.1.0' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('expands all changes and marks the version seen on Esc too', async () => {
    render(<WhatsNewHost version="0.1.0" />);
    await screen.findByRole('dialog');
    const more = screen.getByRole('button', { name: 'Zobacz wszystkie zmiany' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/Wiedza daje agentom Twoje dokumenty/)).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(h.updateSettings).toHaveBeenCalledWith({ lastSeenRelease: '0.1.0' });
  });

  it('stores the running version for a brand-new person and shows nothing', async () => {
    h.settings = {};
    render(<WhatsNewHost version="0.1.0" />);
    await waitFor(() => expect(h.updateSettings).toHaveBeenCalledWith({ lastSeenRelease: '0.1.0' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows nothing when the version was seen or has no entry', async () => {
    const firstOnly = (await import('./releases')).RELEASES.filter((r) => r.version === '0.1.0');
    h.settings = { lastSeenRelease: '0.1.0' };
    render(<WhatsNewHost version="0.1.0" releases={firstOnly} />);
    cleanup();
    h.settings = { lastSeenRelease: '0.1.0' };
    render(<WhatsNewHost version="0.1.1" releases={firstOnly} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(h.updateSettings).not.toHaveBeenCalled();
  });

  it('folds older skipped releases below the newest one', async () => {
    render(<WhatsNewHost version="0.1.0" releases={[older, ...(await import('./releases')).RELEASES]} />);
    await screen.findByRole('dialog', { name: 'Witaj w Hive5' });
    const earlier = screen.getByRole('button', { name: 'Wcześniejsza aktualizacja' });
    fireEvent.click(earlier);
    expect(screen.getByText('Wersja 0.0.5, 20 listopada 2026')).toBeTruthy();
  });

  it('does not open over /whats-new, and counts opening that page as seen', async () => {
    h.pathname = '/whats-new';
    render(<WhatsNewHost version="0.1.0" />);
    await waitFor(() => expect(h.updateSettings).toHaveBeenCalledWith({ lastSeenRelease: '0.1.0' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('speaks English with the English catalog', async () => {
    setLocalePreference('en');
    render(<WhatsNewHost version="0.1.0" />);
    expect(await screen.findByRole('dialog', { name: 'Welcome to Hive5' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Got it' })).toBeTruthy();
    expect(screen.getByText('Version 0.1.0, December 10, 2026')).toBeTruthy();
  });

  it('lists every release up to the running version on /whats-new', () => {
    render(<WhatsNewPage version="0.1.0" releases={[older, ...[]]} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Nowości' })).toBeTruthy();
    expect(screen.getByText('Wersja 0.0.5, 20 listopada 2026')).toBeTruthy();
    expect(screen.queryByText('Twoja wersja')).toBeNull();
    cleanup();
    render(<WhatsNewPage version="0.1.0" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Witaj w Hive5' })).toBeTruthy();
    expect(screen.getByText('Twoja wersja')).toBeTruthy();
    expect(screen.getByText(/Wiedza daje agentom Twoje dokumenty/)).toBeTruthy();
  });

  it('puts the chevron of every linked feature card in the same corner, and the release title is semibold (PLQ-725)', () => {
    const linked: Release = {
      ...older,
      version: '0.1.0',
      highlights: [
        { id: 'a', icon: Sparkles, title: '0.1.0.h.chat.title', body: '0.1.0.h.chat.body', link: '/chat' },
        { id: 'b', icon: Sparkles, title: '0.1.0.h.chat.title', body: '0.1.0.h.chat.body' },
      ],
    };
    render(<WhatsNewPage version="0.1.0" releases={[linked]} />);
    const chevrons = screen.getAllByTestId('highlight-chevron');
    expect(chevrons).toHaveLength(1);
    expect(chevrons[0]?.closest('a')).toBeNull();
    expect(screen.getByRole('heading', { level: 2 }).className).toContain('font-semibold');
  });

  it('shows a brand empty state when no release is written yet', () => {
    render(<WhatsNewPage version="0.0.1" />);
    expect(screen.getByText('Opis zmian w tej wersji jeszcze nie powstał.')).toBeTruthy();
  });
});
