import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DevicePreview, RunPreview } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
const openExternal = vi.fn();

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a) },
  platform: { openExternal: (url: string) => openExternal(url) },
  useSession: () => ({ org: { id: 'o' }, user: { id: 'u' } }),
  useWsEvent: () => undefined,
  TopBarButton: (props: object) => <button type="button" {...props} />,
}));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a href="/run">{children}</a>, useNavigate: () => vi.fn() }));

const { PreviewStep, RunPreviewSection, TaskPreviews } = await import('./RunPreview');
const { OpenPreviews, OpenPreviewsIndicator } = await import('./OpenPreviews');

const CLOSED: RunPreview = { runId: 'r1', onMyDevice: true, refusal: null, open: null };
const OPEN: RunPreview = { ...CLOSED, open: { openedAt: '2026-12-28T10:00:00.000Z', closesAt: '2026-12-28T11:00:00.000Z', people: 2 } };
const URL = 'https://p1.previews.net/.hive5/open#ticket';

let preview: RunPreview | null;
let mine: DevicePreview[];
const show = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
const button = (name: string | RegExp) => screen.queryByRole('button', { name });

beforeEach(() => {
  setLocalePreference('en');
  mine = [];
  get.mockImplementation((url: string) => Promise.resolve(url === '/api/runners/previews' ? { previews: mine } : url.includes('/tasks/') ? { previews: preview ? [preview] : [] } : { preview }));
  post.mockImplementation((url: string) => Promise.resolve(url.endsWith('/visit') ? { url: URL } : { preview: OPEN }));
  del.mockResolvedValue({ preview: CLOSED });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

describe('live preview (PLQ-913, D194)', () => {
  it('is closed until the owner of the device opens it', async () => {
    preview = CLOSED;
    show(<RunPreviewSection runId="r1" />);
    await screen.findByText('Closed');
    expect(button('See the application')).toBeNull();
    fireEvent.click(button('Open the preview')!);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/runners/runs/r1/preview', {}, expect.anything()));
  });

  it('offers no switch to another person, only the application while it is open', async () => {
    preview = { ...CLOSED, onMyDevice: false };
    show(<RunPreviewSection runId="r1" />);
    await screen.findByText(/The owner of the device can open/);
    expect(button('Open the preview')).toBeNull();
    cleanup();
    preview = { ...OPEN, onMyDevice: false };
    show(<TaskPreviews taskId="t1" projectId="p1" />);
    await screen.findByText(/2 people have opened it/);
    expect(button('Close the preview')).toBeNull();
    fireEvent.click(button('See the application')!);
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith(URL));
  });

  it('the bar of the run shows an open preview with a way to close it, and offers a closed one only to the owner of the device', async () => {
    preview = OPEN;
    show(<PreviewStep runId="r1" />);
    await screen.findByText(/Never enter your Hive5 password/);
    expect(button('See the application')).toBeTruthy();
    fireEvent.click(button('Close the preview')!);
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/runners/runs/r1/preview', expect.anything()));
    cleanup();
    preview = CLOSED;
    show(<PreviewStep runId="r1" />);
    await waitFor(() => expect(button('Open the preview')).toBeTruthy());
    cleanup();
    preview = { ...CLOSED, onMyDevice: false };
    get.mockClear();
    const other = show(<PreviewStep runId="r1" />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(other.container.textContent).toBe('');
  });

  it.each([
    ['not_configured', /Previews are not set up on this Hive5 server/],
    ['unsafe_address', /is not safe, so previews stay off/],
  ] as const)('says why nothing can be opened: %s', async (refusal, text) => {
    preview = { ...CLOSED, refusal };
    show(<RunPreviewSection runId="r1" />);
    await screen.findByText(text);
    expect(button('Open the preview')).toBeNull();
  });

  it('shows the owner on every page that one is open, with a way to close it at once', async () => {
    show(<OpenPreviewsIndicator variant="bar" />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    mine = [{ runId: 'r1', deviceId: 'd1', deviceName: 'Laptop', ...OPEN.open! }];
    show(<OpenPreviewsIndicator variant="bar" />);
    fireEvent.click(await screen.findByRole('button', { name: '1 live preview is open on your device' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Close the preview on Laptop' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/runners/runs/r1/preview', expect.anything()));
  });

  it('lists the open ones in Settings, Devices', async () => {
    mine = [{ runId: 'r1', deviceId: 'd1', deviceName: 'Laptop', ...OPEN.open! }];
    show(<OpenPreviews />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close the preview on Laptop' }));
    await waitFor(() => expect(del).toHaveBeenCalled());
  });
});
