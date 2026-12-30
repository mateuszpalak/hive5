import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';

const h = vi.hoisted(() => ({ role: 'admin', off: new Set<string>(), apps: [] as unknown[], catalog: [] as unknown[] }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, search, children, ...rest }: { to: string; search: Record<string, string>; children: ReactNode }) => (
    <a href={`${to}?${new URLSearchParams(search).toString()}`} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../session', () => ({ useSession: () => ({ org: { id: 'org-1' }, hasRole: () => h.role === 'admin' }) }));
vi.mock('@/lib/api', () => ({ api: { get: async () => ({ integrations: h.apps }) } }));
vi.mock('@/lib/hooks', () => ({ useWsEvent: () => {} }));
vi.mock('@/lib/org-modules', () => ({ useModulesOff: () => h.off }));
vi.mock('../module-provided', () => ({ useCatalogItems: () => ({ data: h.catalog }) }));
vi.mock('@/lib/slots', () => ({ slotEntries: () => [{ id: 'icon', component: ({ slug, size }: { slug: string; size: string }) => <i>{`${slug}:${size}`}</i> }] }));

const { HomeApps } = await import('./HomeApps');

const app = (slug: string, name: string, configured: boolean) => ({ slug, name, icon: slug, available: true, configured, enabled: true });
const offer = (slug: string, name: string, enabled?: boolean) => ({ kind: 'app', slug, name, icon: slug, installable: true, installed: enabled === undefined ? null : { enabled } });

function show() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <HomeApps />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setLocalePreference('en');
  h.role = 'admin';
  h.off = new Set();
  h.catalog = [];
  h.apps = [app('github', 'GitHub', false), app('linear', 'Linear', true), app('sentry', 'Sentry', true)];
});
afterEach(cleanup);

describe('Apps at the bottom of the Home panel (PLQ-988)', () => {
  it('shows the connected apps first, then the ones to connect, and counts the connected', async () => {
    const { container } = show();
    const link = await screen.findByRole('link', { name: '2 connected' });
    expect(link.getAttribute('href')).toBe('/settings?tab=automations-integrations');
    expect(link.getAttribute('title')).toBe('Linear: connected\nSentry: connected\nGitHub: not connected');
    const logos = [...container.querySelectorAll('[data-app-logo]')];
    expect(logos.map((e) => e.textContent)).toEqual(['linear:xs', 'sentry:xs', 'github:xs']);
    expect(logos.map((e) => e.className.includes('grayscale'))).toEqual([false, false, true]);
  });

  it('invites to connect when nothing is connected, and leads a member to the Marketplace', async () => {
    h.role = 'member';
    h.apps = [app('github', 'GitHub', false)];
    show();
    expect((await screen.findByRole('link', { name: 'Connect apps' })).getAttribute('href')).toBe('/marketplace?tab=app');
  });

  it('shows the apps of the Marketplace when nothing is installed, and leads an admin there', async () => {
    h.apps = [];
    h.catalog = [offer('github', 'GitHub'), offer('linear', 'Linear'), offer('sentry', 'Sentry')];
    const { container } = show();
    expect((await screen.findByRole('link', { name: 'Connect apps' })).getAttribute('href')).toBe('/marketplace?tab=app');
    expect(container.querySelectorAll('[data-app-logo]')).toHaveLength(3);
    expect(container.querySelector('.grayscale')).toBeNull();
  });

  it('an installed app counts as connected only when it is set up', async () => {
    h.apps = [app('github', 'GitHub', false), app('linear', 'Linear', true)];
    h.catalog = [offer('github', 'GitHub', true), offer('linear', 'Linear', true), offer('sentry', 'Sentry'), offer('tailscale', 'Tailscale', true)];
    const { container } = show();
    await screen.findByRole('link', { name: '2 connected' });
    expect([...container.querySelectorAll('[data-app-logo]')].map((e) => e.getAttribute('data-app-logo'))).toEqual(['linear', 'tailscale', 'github', 'sentry']);
  });

  it('leaves out an integration the organization turned off', async () => {
    h.off = new Set(['integrations-linear']);
    const { container } = show();
    await screen.findByRole('link', { name: '1 connected' });
    expect(container.querySelector('[data-app-logo=linear]')).toBeNull();
  });

  it('is not there without the automations module', async () => {
    h.off = new Set(['automations']);
    const { container } = show();
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});
