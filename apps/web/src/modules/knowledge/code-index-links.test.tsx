import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { CodeIndexOverview, SemanticStatus } from './types';

const overview: CodeIndexOverview = {
  available: true,
  unavailableReason: '',
  semantic: true,
  intervalMinutes: 15,
  limits: { maxFileKb: 256, maxFiles: 5000, maxTotalMb: 40 },
  canManage: true,
  repos: [],
};
const status: SemanticStatus = {
  model: 'multilingual-e5-small',
  dimensions: 384,
  ready: true,
  indexed: 0,
  total: 0,
  pending: 0,
  lastError: null,
  updatedAt: null,
  available: true,
  unavailableReason: '',
  enabled: true,
  phase: 'ready',
  chunks: 0,
};
const idle = { mutate: vi.fn(), isPending: false };
const session = vi.hoisted(() => ({ project: null as { id: string; name: string } | null }));
const codeSearch = vi.hoisted(() => vi.fn((_filters: { projectId?: string | undefined }, _enabled?: boolean) => ({ data: undefined, isLoading: false })));

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  useSession: () => ({ org: { id: 'o1' }, project: session.project, projects: [] }),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search, ...rest }: { children: React.ReactNode; to: string; search?: { tab?: string } } & Record<string, unknown>) => (
    <a {...rest} href={search?.tab ? `${to}?tab=${search.tab}` : to}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}));
vi.mock('./api', async () => ({
  ...(await vi.importActual<object>('./api')),
  useCodeIndex: () => ({ data: overview, isLoading: false }),
  useCodeSearch: codeSearch,
  useCodeMutations: () => ({ setEnabled: idle, sync: idle }),
  useCodeFile: () => ({ data: undefined, isLoading: false }),
  useSemantic: () => ({ data: { status, canManage: true }, isLoading: false }),
  useSemanticMutations: () => ({ setEnabled: idle, reindex: idle }),
}));
vi.mock('./components', async () => ({
  ...(await vi.importActual<object>('./components')),
  KnowledgeHeader: () => null,
  useSearchParams: () => ({}),
}));

import { CodePage } from './CodePage';
import { SemanticSettingsPanel } from './SemanticSettingsPanel';

afterEach(() => {
  cleanup();
  session.project = null;
  codeSearch.mockClear();
});

describe('code index switch and Settings → Knowledge link each other (PLQ-598)', () => {
  it('Settings → Knowledge says the switch is per repository and links to Knowledge → Code', () => {
    render(<SemanticSettingsPanel />);
    expect(screen.getByText('Indeksowanie kodu włącza się i wyłącza dla każdego repozytorium w Wiedza → Kod.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Zarządzaj indeksowaniem kodu' }).getAttribute('href')).toBe('/knowledge/code');
  });

  it('Knowledge → Code links back to the search settings, also with no project yet', () => {
    render(<CodePage />);
    expect(screen.getByRole('link', { name: 'Ustawienia wyszukiwania (Ustawienia → Wyszukiwanie w Wiedzy)' }).getAttribute('href')).toBe('/settings?tab=knowledge-search');
  });
});

describe('Knowledge → Code follows the top bar project (D132, PLQ-798)', () => {
  it('has no project select of its own and searches the top bar project', () => {
    session.project = { id: 'p1', name: 'Alpha' };
    render(<CodePage />);
    expect(screen.queryByRole('combobox', { name: 'Projekt' })).toBeNull();
    expect(codeSearch.mock.calls.at(-1)?.[0].projectId).toBe('p1');
  });

  it('searches every project with All projects in the top bar', () => {
    render(<CodePage />);
    expect(codeSearch.mock.calls.at(-1)?.[0].projectId).toBeUndefined();
  });
});
