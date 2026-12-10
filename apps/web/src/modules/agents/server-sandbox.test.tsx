import { agentsRuntimeResponseSchema } from '@hive/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocalePreference } from '@/lib/i18n';

const h = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get: h.get }, ApiError: class extends Error {} }));

const { NoSandboxBadge, ServerSandboxWarning } = await import('./ServerSandbox');

afterEach(() => {
  cleanup();
  h.get.mockReset();
  setLocalePreference('pl');
});

function show(target: string | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ServerSandboxWarning target={target} />
      <span>ready</span>
    </QueryClientProvider>,
  );
}

describe('server sandbox warning (PLQ-556, D53)', () => {
  it('warns with a warning chip when the server runs agents without a sandbox', async () => {
    h.get.mockResolvedValue({ server: 'core', sandbox: 'none' });
    show('server');
    expect((await screen.findByText('Bez sandboxa')).getAttribute('data-tone')).toBe('warning');
    expect(screen.getByTestId('server-sandbox-warning').textContent).toMatch(/runnerze VPS z sandboxem/);
    expect(h.get).toHaveBeenCalledWith('/api/agents/runtime', agentsRuntimeResponseSchema);
  });

  it('treats a server that does not report the sandbox (before PLQ-556) as unsandboxed', async () => {
    h.get.mockResolvedValue({ server: 'sdk' });
    show('server');
    expect(await screen.findByText('Bez sandboxa')).toBeTruthy();
  });

  it('stays quiet for a sandboxed server, a device, an unknown default and a server without the agents module', async () => {
    h.get.mockResolvedValue({ server: 'core', sandbox: 'bwrap' });
    show('server');
    await screen.findByText('ready');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('server-sandbox-warning')).toBeNull();
    cleanup();

    h.get.mockResolvedValue({ server: 'core', sandbox: 'none' });
    show('device:d1');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('server-sandbox-warning')).toBeNull();
    cleanup();
    show(null);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('server-sandbox-warning')).toBeNull();
    cleanup();

    h.get.mockRejectedValue(new Error('404'));
    show('server');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('server-sandbox-warning')).toBeNull();
  });

  it('has an English text and a hint for screen readers', () => {
    setLocalePreference('en');
    render(<NoSandboxBadge />);
    const chip = screen.getByText('No sandbox');
    expect(chip.getAttribute('data-tone')).toBe('warning');
    expect(chip.getAttribute('title')).toMatch(/without an OS sandbox/);
  });
});
