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
  useCodeSearch: () => ({ data: undefined, isLoading: false }),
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

afterEach(cleanup);

describe('code index switch and Settings → Knowledge link each other (PLQ-598)', () => {
  it('Settings → Knowledge says the switch is per repository and links to Knowledge → Code', () => {
    render(<SemanticSettingsPanel />);
    expect(screen.getByText('Indeksowanie kodu włącza się i wyłącza dla każdego repozytorium w Wiedza → Kod.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Zarządzaj indeksowaniem kodu' }).getAttribute('href')).toBe('/knowledge/code');
  });

  it('Knowledge → Code links back to the search settings, also with no project yet', () => {
    render(<CodePage />);
    expect(screen.getByRole('link', { name: 'Ustawienia wyszukiwania (Ustawienia → Wiedza)' }).getAttribute('href')).toBe('/settings?tab=knowledge-search');
  });
});
