import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FeaturesResponse, PreviewFeatureState } from '@hive/contracts';

const h = vi.hoisted(() => ({
  role: 'member',
  features: [] as PreviewFeatureState[],
  get: vi.fn(),
  put: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: { get: h.get, put: h.put }, ApiError: class extends Error {} }));
vi.mock('@/lib/hooks', () => ({ useWsEvent: () => {} }));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: h.toastError, success: vi.fn() } }));
vi.mock('./session', () => ({
  useSession: () => ({
    user: { id: 'me' },
    org: { id: 'org-1', role: h.role },
    hasRole: (r: string) => r === 'member' || h.role === 'admin',
  }),
}));

import { setLocalePreference } from '@/lib/i18n';
import { orgModules } from '@/lib/org-modules';
import { ExperimentalPanel, featureText } from './ExperimentalPanel';

const feature = (id: string, name: string, over: Partial<PreviewFeatureState> = {}): PreviewFeatureState => ({
  id,
  name,
  description: `${name}: opis`,
  platforms: ['web', 'desktop'],
  default: false,
  orgEnabled: true,
  userEnabled: null,
  enabled: false,
  ...over,
});

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ExperimentalPanel />
    </QueryClientProvider>,
  );
}

const sw = (name: RegExp) => screen.getByRole('switch', { name });

describe('Settings → Features: in preview', () => {
  beforeEach(() => {
    h.role = 'member';
    h.features = [feature('inbox', 'Skrzynka'), feature('channel-canvas', 'Dokument kanału')];
    h.get.mockImplementation(async (): Promise<FeaturesResponse> => ({ features: h.features }));
    h.put.mockReset();
    h.toastError.mockReset();
  });
  afterEach(cleanup);

  it('saves the own toggle and flips the switch before the server answers', async () => {
    let resolve!: () => void;
    h.put.mockImplementation(
      (path: string, body: { enabled: boolean }) =>
        new Promise((r) => {
          resolve = () => {
            h.features = h.features.map((f) => (path.endsWith(`/${f.id}`) ? { ...f, userEnabled: body.enabled, enabled: body.enabled } : f));
            r({ features: h.features });
          };
        }),
    );
    renderPanel();
    await screen.findByText('Skrzynka');
    fireEvent.click(sw(/^Skrzynka: włącz dla siebie/));
    await waitFor(() => expect(sw(/^Skrzynka: wyłącz dla siebie/).getAttribute('aria-checked')).toBe('true'));
    expect(h.put).toHaveBeenCalledWith('/api/me/features/inbox', { enabled: true }, expect.anything());
    resolve();
    await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));
    expect(sw(/^Skrzynka/).getAttribute('aria-checked')).toBe('true');
    expect(h.toastError).not.toHaveBeenCalled();
  });

  it('rolls the switch back and names the error when the save fails', async () => {
    h.put.mockRejectedValue(new Error('Brak połączenia z serwerem Hive5'));
    renderPanel();
    await screen.findByText('Dokument kanału');
    fireEvent.click(sw(/^Dokument kanału: włącz dla siebie/));
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith('Nie udało się zapisać ustawienia', { description: 'Brak połączenia z serwerem Hive5' }));
    expect(sw(/^Dokument kanału/).getAttribute('aria-checked')).toBe('false');
  });

  it('shows members why a feature switched off by the org cannot be turned on, without an org switch', async () => {
    h.features = [feature('inbox', 'Skrzynka', { orgEnabled: false, userEnabled: true })];
    renderPanel();
    await screen.findByText('Wyłączone w organizacji');
    expect(screen.getByText(/Administrator wyłączył tę funkcję dla całej organizacji/)).toBeTruthy();
    expect((sw(/^Skrzynka/) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('switch', { name: /w organizacji/ })).toBeNull();
  });

  it('lets admins switch a feature off for the org', async () => {
    h.role = 'admin';
    h.put.mockImplementation(async (path: string) => {
      h.features = h.features.map((f) => (path.endsWith(`/${f.id}`) ? { ...f, orgEnabled: false, enabled: false } : f));
      return { features: h.features };
    });
    renderPanel();
    await screen.findByText('Skrzynka');
    fireEvent.click(sw(/^Skrzynka: wyłącz w organizacji/));
    await waitFor(() => expect(h.put).toHaveBeenCalledWith('/api/orgs/org-1/features/inbox', { enabled: false }, expect.anything()));
    await screen.findByText('Wyłączone w organizacji');
  });

  describe('a feature that is also a module (PLQ-948)', () => {
    const module = (id: string, enabled: boolean) => ({ id, optional: true, enabled, requires: [] });
    beforeEach(() => {
      orgModules.setCurrentOrg('org-1');
      h.role = 'admin';
      h.put.mockImplementation(async (path: string, body: { enabled: boolean | null }) =>
        path.includes('/modules/') ? { modules: [module(path.split('/').at(-1)!, body.enabled === true)] } : { features: h.features },
      );
    });
    afterEach(() => orgModules.reset());

    it('has one switch for the organization, which turns the module off and on', async () => {
      renderPanel();
      await screen.findByText('Dokument kanału');
      expect(screen.getAllByText('Dokument kanału')).toHaveLength(1);
      fireEvent.click(sw(/^Dokument kanału: wyłącz w organizacji/));
      await waitFor(() => expect(h.put).toHaveBeenCalledWith('/api/orgs/org-1/modules/canvas', { enabled: false }, expect.anything()));
      expect(h.put).toHaveBeenCalledTimes(1);
      await waitFor(() => expect((sw(/^Dokument kanału: włącz dla siebie/) as HTMLButtonElement).disabled).toBe(true));
      fireEvent.click(await screen.findByRole('switch', { name: /^Dokument kanału: włącz w organizacji/ }));
      await waitFor(() => expect(h.put).toHaveBeenLastCalledWith('/api/orgs/org-1/modules/canvas', { enabled: true }, expect.anything()));
    });

    it('keeps the workspace tools together under the switch of their module, locked while it is off', async () => {
      h.features = [feature('herdr', 'herdr'), feature('orca', 'orca'), feature('rex', 'rex')];
      renderPanel();
      const tool = await screen.findByRole('switch', { name: /^Integracja z herdr: wyłącz w organizacji/ });
      expect((tool as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(sw(/^Narzędzia.*: wyłącz w organizacji/));
      await waitFor(() => expect(h.put).toHaveBeenCalledWith('/api/orgs/org-1/modules/workspace-tools', { enabled: false }, expect.anything()));
      await waitFor(() => expect((sw(/^Integracja z herdr: włącz w organizacji/) as HTMLButtonElement).disabled).toBe(true));
      expect((sw(/^Integracja z herdr: włącz dla siebie/) as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it('lists the herdr integration (D46) off by default, in the app language', async () => {
    h.features = [feature('herdr', 'herdr integration')];
    renderPanel();
    await screen.findByText('Integracja z herdr');
    expect(screen.getByText(/Gdy wyłączona, Hive5 nie łączy się z herdr/)).toBeTruthy();
    expect(sw(/^Integracja z herdr: włącz dla siebie/).getAttribute('aria-checked')).toBe('false');
  });
});

describe('featureText', () => {
  afterEach(() => setLocalePreference('pl'));

  it('translates known features and falls back to the server text', () => {
    setLocalePreference('en');
    expect(featureText({ id: 'herdr', name: 'x', description: 'y' }, 'name')).toBe('herdr integration');
    setLocalePreference('pl');
    expect(featureText({ id: 'herdr', name: 'x', description: 'y' }, 'name')).toBe('Integracja z herdr');
    expect(featureText({ id: 'something-new', name: 'Something new', description: 'From the server' }, 'description')).toBe('From the server');
  });
});
