import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComposerToolsSlotProps } from '@/shell';
import { setLocalePreference } from '@/lib/i18n';

const ME = 'u-me';
const MAC = '11111111-1111-4111-8111-111111111111';
const VPS = '22222222-2222-4222-8222-222222222222';
const BOBS = '33333333-3333-4333-8333-333333333333';
let repos: { id: string; name: string; primary?: boolean }[] = [];

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/composer-options')),
  useSession: () => ({
    user: { id: ME },
    project: { id: 'p-current', name: 'Current' },
    projects: [
      { id: 'p-shop', name: 'Shop' },
      { id: 'p-current', name: 'Current' },
    ],
  }),
  useServerCapability: () => true,
  useProjectRepos: (projectId: string | null) => ({ repos: projectId ? repos : [], isLoading: false }),
  useRunnerDeviceList: () => ({
    data: [
      { id: MAC, name: 'MacBook', ownerId: ME, online: true, revokedAt: null },
      { id: VPS, name: 'VPS', ownerId: ME, online: false, revokedAt: null },
      { id: BOBS, name: 'Bob laptop', ownerId: 'bob', online: true, revokedAt: null },
    ],
  }),
}));

const { ComposerContextRow, savedWhere } = await import('./composer-context');
const { composerOptions } = await import('@/lib/composer-options');

const props = (patch: Partial<ComposerToolsSlotProps> = {}): ComposerToolsSlotProps => ({
  channelId: 'c1',
  channelName: 'shop',
  composerKey: 'c1:',
  direct: false,
  agentId: null,
  canWrite: true,
  archived: false,
  projectId: 'p-shop',
  ...patch,
});

beforeEach(() => {
  localStorage.clear();
  savedWhere.reset();
  repos = [
    { id: 'r-web', name: 'shop-web', primary: true },
    { id: 'r-api', name: 'shop-api' },
  ];
  setLocalePreference('en');
});
afterEach(() => {
  cleanup();
  composerOptions.clear('c1:');
});

describe('D83: the composer context row', () => {
  it('shows the project, "Automatic" and "Preferred device"; only my own devices are offered', () => {
    render(<ComposerContextRow {...props()} />);
    expect(screen.getByTestId('context-project').textContent).toBe('Shop');
    expect(screen.getByTestId('context-repo').textContent).toContain('Automatic');
    expect(screen.getByTestId('context-device').textContent).toContain('Preferred device');
    fireEvent.click(screen.getByTestId('context-device'));
    const items = screen.getAllByRole('menuitem').map((i) => i.textContent);
    expect(items.some((x) => x?.includes('MacBook'))).toBe(true);
    expect(items.some((x) => x?.includes('VPS'))).toBe(true);
    expect(items.some((x) => x?.includes('Bob laptop'))).toBe(false);
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false });
  });

  it('a picked device and repository go with the next messages and are kept for the conversation', () => {
    render(<ComposerContextRow {...props()} />);
    fireEvent.click(screen.getByTestId('context-device'));
    fireEvent.click(screen.getByRole('menuitem', { name: /VPS/ }));
    fireEvent.click(screen.getByTestId('context-repo'));
    fireEvent.click(screen.getByRole('menuitem', { name: /shop-api/ }));
    expect(screen.getByTestId('context-device').textContent).toContain('VPS');
    expect(screen.getByTestId('context-device').textContent).toContain('offline');
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false, runnerTarget: `device:${VPS}`, repoId: 'r-api' });
    // "Plan" is per message, the place stays
    composerOptions.set('c1:', { planFirst: true });
    composerOptions.clear('c1:');
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false, runnerTarget: `device:${VPS}`, repoId: 'r-api' });

    cleanup();
    expect(composerOptions.get('c1:').runnerTarget).toBeUndefined();
    savedWhere.reset(); // read back from localStorage, like after a reload
    render(<ComposerContextRow {...props()} />);
    expect(composerOptions.get('c1:')).toMatchObject({ runnerTarget: `device:${VPS}`, repoId: 'r-api' });
    // another conversation starts automatic
    cleanup();
    render(<ComposerContextRow {...props({ channelId: 'c2', composerKey: 'c2:' })} />);
    expect(composerOptions.get('c2:').runnerTarget).toBeUndefined();
  });

  it('a stored device or repository that is gone falls back to automatic; a DM uses my current project', () => {
    savedWhere.set(ME, 'c1', { runnerTarget: `device:${BOBS}`, repoId: 'r-removed' });
    render(<ComposerContextRow {...props()} />);
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false });
    expect(screen.getByTestId('context-repo').textContent).toContain('Automatic');
    cleanup();
    repos = [];
    render(<ComposerContextRow {...props({ projectId: null, direct: true })} />);
    expect(screen.getByTestId('context-project').textContent).toBe('Current');
    expect(screen.queryByTestId('context-repo')).toBeNull();
  });

  it('nothing when I cannot write here', () => {
    const { container } = render(<ComposerContextRow {...props({ canWrite: false })} />);
    expect(container.textContent).toBe('');
  });
});
