import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CodeIndexOverview, CodeRepoInfo, CodeSearchHit } from './types';

const h = vi.hoisted(() => ({ setEnabled: vi.fn(), sync: vi.fn() }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search, ...rest }: { children: React.ReactNode; to: string; search?: Record<string, string> } & Record<string, unknown>) => (
    <a {...rest} href={search?.['tab'] ? `${to}?tab=${search['tab']}` : to}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}));
vi.mock('./api', async () => ({
  ...(await vi.importActual<object>('./api')),
  useCodeMutations: () => ({ setEnabled: { mutate: h.setEnabled, isPending: false }, sync: { mutate: h.sync, isPending: false, variables: undefined } }),
}));
vi.mock('./components', async () => ({
  ...(await vi.importActual<object>('./components')),
  useScopeLabel: () => () => 'Sklep',
}));

const { CodeHitCard } = await import('./CodeHitCard');
const { CodeRepos } = await import('./CodeRepos');
const { DocEditorBar } = await import('./DocEditorBar');

afterEach(() => {
  cleanup();
  h.setEnabled.mockReset();
  h.sync.mockReset();
});

const repo: CodeRepoInfo = {
  projectId: 'p1',
  projectName: 'Sklep',
  repoId: 'r1',
  repoName: 'payments',
  source: 'acme/payments',
  branch: 'main',
  primary: true,
  enabled: true,
  status: 'ready',
  indexedCommit: 'abcdef1234',
  files: 3,
  bytes: 2048,
  chunks: 4,
  embedded: 4,
  skipped: {},
  truncated: false,
  lastError: null,
  lastSyncedAt: null,
};

const overview: CodeIndexOverview = {
  available: true,
  unavailableReason: '',
  semantic: true,
  intervalMinutes: 15,
  limits: { maxFileKb: 256, maxFiles: 5000, maxTotalMb: 40 },
  canManage: true,
  repos: [repo],
};

describe('Knowledge tabs in design v2 (PLQ-711)', () => {
  it('shows a code hit as a card with the repository, the path and the lines, and opens the file', () => {
    const onOpen = vi.fn();
    const hit = {
      id: '1',
      projectId: 'p1',
      projectName: 'Sklep',
      repoId: 'r1',
      repoName: 'payments',
      path: 'src/order.ts',
      language: 'ts',
      startLine: 41,
      endLine: 58,
      symbol: null,
      snippet: 'const key = randomUUID();',
      snippetStartLine: 41,
      commit: null,
      url: 'https://github.com/acme/payments/blob/main/src/order.ts#L41',
      rank: 1,
    } as CodeSearchHit;
    render(<CodeHitCard hit={hit} query="key" onOpen={onOpen} />);
    expect(screen.getByText('payments')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Otwórz na GitHubie/ }).getAttribute('href')).toBe(hit.url);
    fireEvent.click(screen.getByRole('button', { name: /src\/order\.ts/ }));
    expect(onOpen).toHaveBeenCalledWith(hit);
  });

  it('lists the project repositories beside the results, with Sync and the index switch for a manager', () => {
    render(<CodeRepos overview={overview} />);
    expect(screen.getByRole('complementary', { name: 'Repozytoria projektów' })).toBeTruthy();
    expect(screen.getByText('Główne')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Synchronizuj' }));
    expect(h.sync).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('switch'));
    expect(h.setEnabled.mock.calls[0]![0]).toEqual({ repo, enabled: false });
  });

  it('hides Sync and the switch from a member who cannot manage the index', () => {
    render(<CodeRepos overview={{ ...overview, canManage: false }} />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Synchronizuj' })).toBeNull();
  });

  it('puts Cancel and Save into the editor bar, the shortcut only in the tooltip (D63)', () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(<DocEditorBar scope={{ kind: 'project', projectId: 'p1' }} editing saving={false} canSave onCancel={onCancel} onSave={onSave} />);
    expect(screen.getByRole('heading', { name: 'Edycja dokumentu' })).toBeTruthy();
    expect(document.querySelector('kbd')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz' }));
    expect(onSave).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
