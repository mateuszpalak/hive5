import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const session = vi.hoisted(() => ({ isNative: true, token: 'secret' as string | null }));
vi.mock('@/platform', () => ({
  platform: {
    get isNative() {
      return session.isNative;
    },
    token: () => session.token,
  },
}));
vi.mock('./api', () => ({ apiUrl: (path: string) => `http://hive.test${path}` }));

import { fetchAttachment, MAX_CACHED_BLOB_URLS, useAttachmentSrc } from './attachment-src';

const fetchMock = vi.fn();
const revoke = vi.fn();
const respond = (url: string) => ({ ok: true, status: 200, blob: () => Promise.resolve({ url }) });
const fetchesOf = (path: string) => fetchMock.mock.calls.filter(([url]) => url === `http://hive.test${path}`).length;
const blobOf = (path: string) => `blob:http://hive.test${path}`;

async function showAndClose(path: string) {
  const view = renderHook(() => useAttachmentSrc(path));
  await waitFor(() => expect(view.result.current.src).toBe(blobOf(path)));
  view.unmount();
}

async function fillCache(prefix: string) {
  const paths = Array.from({ length: MAX_CACHED_BLOB_URLS }, (_, i) => `/${prefix}/${i}`);
  const views = paths.map((path) => renderHook(() => useAttachmentSrc(path)));
  await waitFor(() => expect(views.map((view) => view.result.current.src)).toEqual(paths.map(blobOf)));
  views.forEach((view) => view.unmount());
}

beforeEach(() => {
  session.isNative = true;
  session.token = 'secret';
  fetchMock.mockReset().mockImplementation((url: string) => Promise.resolve(respond(url)));
  revoke.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  URL.createObjectURL = vi.fn((blob: unknown) => `blob:${(blob as { url: string }).url}`);
  URL.revokeObjectURL = revoke;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useAttachmentSrc', () => {
  it('uses the plain URL without a fetch in the browser', () => {
    session.isNative = false;
    const { result } = renderHook(() => useAttachmentSrc('/direct'));
    expect(result.current).toEqual({ src: 'http://hive.test/direct', error: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches once with the token and shares the blob URL', async () => {
    await showAndClose('/shared');
    await showAndClose('/shared');
    expect(fetchesOf('/shared')).toBe(1);
    expect(fetchMock).toHaveBeenCalledWith('http://hive.test/shared', { headers: { authorization: 'Bearer secret' }, credentials: 'omit' });
  });

  it('revokes the least recently used URL over the cap and fetches it again when needed', async () => {
    await fillCache('cap');
    await showAndClose('/cap/0');
    revoke.mockClear();
    await showAndClose('/cap/extra');
    expect(revoke.mock.calls).toEqual([[blobOf('/cap/1')]]);
    await showAndClose('/cap/1');
    expect(fetchesOf('/cap/1')).toBe(2);
    expect(fetchesOf('/cap/0')).toBe(1);
  });

  it('keeps a URL that a mounted component still shows and evicts it after the last one unmounts', async () => {
    const first = renderHook(() => useAttachmentSrc('/mounted'), { wrapper: StrictMode });
    const second = renderHook(() => useAttachmentSrc('/mounted'));
    await waitFor(() => expect(second.result.current.src).toBe(blobOf('/mounted')));
    await fillCache('around-mounted');
    first.unmount();
    await fillCache('around-second');
    expect(revoke).not.toHaveBeenCalledWith(blobOf('/mounted'));
    expect(second.result.current.src).toBe(blobOf('/mounted'));
    second.unmount();
    await fillCache('after-mounted');
    expect(revoke.mock.calls.filter(([src]) => src === blobOf('/mounted'))).toHaveLength(1);
  });

  it('reports a failed fetch and tries again on the next mount', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    const failed = renderHook(() => useAttachmentSrc('/flaky'));
    await waitFor(() => expect(failed.result.current).toEqual({ src: null, error: true }));
    failed.unmount();
    await showAndClose('/flaky');
    expect(fetchesOf('/flaky')).toBe(2);
  });

  it('can unmount before the fetch ends and still revokes the late URL on eviction', async () => {
    let finish = (_: unknown) => {};
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const pending = renderHook(() => useAttachmentSrc('/late'));
    pending.unmount();
    await fillCache('around-late');
    expect(revoke).not.toHaveBeenCalledWith(blobOf('/late'));
    await act(async () => finish(respond('http://hive.test/late')));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith(blobOf('/late')));
    expect(pending.result.current).toEqual({ src: null, error: false });
  });

  it('never shows the previous attachment after the URL changes', async () => {
    const seen: [string, string | null][] = [];
    const view = renderHook(
      ({ path }) => {
        const { src } = useAttachmentSrc(path);
        seen.push([path, src]);
        return src;
      },
      { initialProps: { path: '/one' } },
    );
    await waitFor(() => expect(view.result.current).toBe(blobOf('/one')));
    view.rerender({ path: '/two' });
    await waitFor(() => expect(view.result.current).toBe(blobOf('/two')));
    expect(seen.filter(([path, src]) => src !== null && src !== blobOf(path))).toEqual([]);
  });
});

describe('fetchAttachment', () => {
  it('sends cookies in the browser and passes the abort signal', async () => {
    session.isNative = false;
    session.token = null;
    const { signal } = new AbortController();
    await fetchAttachment('/file', signal);
    expect(fetchMock).toHaveBeenCalledWith('http://hive.test/file', { headers: {}, credentials: 'include', signal });
  });
});
