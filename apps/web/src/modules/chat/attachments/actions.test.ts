import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment } from '@hive/contracts';

const mocks = vi.hoisted(() => ({ isNative: false, link: vi.fn(), openExternal: vi.fn(), toastError: vi.fn() }));
vi.mock('@/platform', () => ({
  platform: {
    get isNative() {
      return mocks.isNative;
    },
    openExternal: mocks.openExternal,
  },
}));
vi.mock('@/lib/api', () => ({ apiUrl: (path: string) => `http://hive.test${path}` }));
vi.mock('@/ui', () => ({ toast: { error: mocks.toastError } }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/attachment-actions')),
}));
vi.mock('../api', () => ({ chatApi: { attachmentLink: mocks.link } }));

import { downloadAttachment, openAttachment } from './actions';
import { chatAttachmentMessages } from './messages';

const file: Attachment = { id: 'f1', name: 'report.pdf', mimeType: 'application/pdf', size: 1, url: '/files/f1' };

beforeEach(() => {
  mocks.isNative = false;
  mocks.link.mockReset().mockResolvedValue({ url: 'https://signed.test/f1' });
  mocks.openExternal.mockReset();
  mocks.toastError.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe('chat attachment actions', () => {
  it('downloads through a noopener link in the browser', async () => {
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });
    await downloadAttachment(file);
    expect(clicked.map((a) => [a.href, a.download, a.rel, a.isConnected])).toEqual([['http://hive.test/files/f1?download=1', 'report.pdf', 'noopener', false]]);
    expect(mocks.link).not.toHaveBeenCalled();
  });

  it('downloads and opens through signed links in the native app', async () => {
    mocks.isNative = true;
    await downloadAttachment(file);
    await openAttachment(file);
    expect(mocks.link.mock.calls).toEqual([
      ['f1', { download: true }],
      ['f1', {}],
    ]);
    expect(mocks.openExternal.mock.calls).toEqual([['https://signed.test/f1'], ['https://signed.test/f1']]);
  });

  it('opens the original in a new tab without an opener', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await openAttachment(file);
    expect(open).toHaveBeenCalledWith('http://hive.test/files/f1', '_blank', 'noopener,noreferrer');
  });

  it('shows its own message when the signed link fails', async () => {
    mocks.isNative = true;
    mocks.link.mockRejectedValue(new Error('offline'));
    await downloadAttachment(file);
    await openAttachment(file);
    expect(mocks.toastError.mock.calls).toEqual([
      [chatAttachmentMessages.t('downloadFailed'), { description: 'offline' }],
      [chatAttachmentMessages.t('openFailed'), { description: 'offline' }],
    ]);
  });
});
