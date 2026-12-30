import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';

const h = vi.hoisted(() => ({ integrations: {} as { data?: unknown; isError?: boolean }, projects: [] as { id: string; name: string }[], ask: vi.fn() }));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({ user: { id: 'me' }, org: { id: 'o1' }, projects: h.projects }) }));
vi.mock('./api', () => ({ useIntegrations: () => h.integrations }));
vi.mock('./pr-fix/api', () => ({ prFixSwitchQuery: (org: string, id: string) => ({ queryKey: [org, id], queryFn: () => h.ask(id), retry: false }) }));

import { useIntegrationsValue, usePrFixValue } from './settings-values';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const integration = (name: string, configured: boolean, enabled: boolean) => ({ name, configured, enabled, available: true });

beforeEach(() => {
  setLocalePreference('en');
  h.ask.mockReset();
});
afterEach(() => setLocalePreference('pl'));

describe('values of Integrations and Pull request fixes in Settings (PLQ-948)', () => {
  it('names every integration with its state and never says "connected"', () => {
    h.integrations = { data: [integration('GitHub', true, true), integration('Sentry', false, true)] };
    expect(renderHook(useIntegrationsValue).result.current).toBe('GitHub: set up and on · Sentry: not set up');
    h.integrations = { isError: true };
    expect(renderHook(useIntegrationsValue).result.current).toBeNull();
  });

  it('names the projects where my pull requests are fixed; one failed answer leaves it unknown', async () => {
    h.projects = [
      { id: 'p1', name: 'Shop' },
      { id: 'p2', name: 'Admin' },
    ];
    h.ask.mockImplementation(async (id: string) => ({ people: id === 'p1' ? [{ userId: 'me' }] : [{ userId: 'ola' }] }));
    const { result } = renderHook(usePrFixValue, { wrapper });
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toContain('Shop'));
    expect(result.current).not.toContain('Admin');
    h.ask.mockImplementation(async (id: string) => (id === 'p1' ? { people: [] } : Promise.reject(new Error('down'))));
    const broken = renderHook(usePrFixValue, { wrapper });
    await waitFor(() => expect(h.ask).toHaveBeenCalledTimes(4));
    expect(broken.result.current).toBeNull();
  });

  it('does not ask about more than ten projects', () => {
    h.projects = Array.from({ length: 11 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
    expect(renderHook(usePrFixValue, { wrapper }).result.current).toBeNull();
    expect(h.ask).not.toHaveBeenCalled();
  });
});
