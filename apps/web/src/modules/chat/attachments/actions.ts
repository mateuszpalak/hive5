import type { Attachment } from '@hive/contracts';
import { apiUrl, platform } from '@/shell';
import { toast } from '@/ui';
import { chatApi } from '../api';
import { chatAttachmentMessages } from './messages';

const { t: tr } = chatAttachmentMessages;

/** Save a file: browser download (cookie) or the system browser with a signed link (desktop). */
export async function downloadAttachment(a: Attachment): Promise<void> {
  try {
    if (platform.isNative) {
      const { url } = await chatApi.attachmentLink(a.id, { download: true });
      await platform.openExternal(url);
      return;
    }
    const link = document.createElement('a');
    link.href = apiUrl(`${a.url}?download=1`);
    link.download = a.name;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch (err) {
    toast.error(tr('downloadFailed'), { description: (err as Error).message });
  }
}

/** Open a file in a new tab / the system browser (PDF, text, full-size image). */
export async function openAttachment(a: Attachment): Promise<void> {
  try {
    if (platform.isNative) {
      const { url } = await chatApi.attachmentLink(a.id, {});
      await platform.openExternal(url);
      return;
    }
    window.open(apiUrl(a.url), '_blank', 'noopener,noreferrer');
  } catch (err) {
    toast.error(tr('openFailed'), { description: (err as Error).message });
  }
}

/**
 * The bytes of a file already shared in a conversation, as a `File` the composer uploads again
 * ("Attach, From Files"): a sent attachment belongs to its message, so the new message gets a copy.
 */
export async function fetchAttachmentFile(a: Pick<Attachment, 'url' | 'name' | 'mimeType'>, signal?: AbortSignal): Promise<File> {
  const token = platform.token();
  const res = await fetch(apiUrl(a.url), { headers: token ? { authorization: `Bearer ${token}` } : {}, credentials: platform.isNative ? 'omit' : 'include', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(tr('fetchFailed', { status: res.status }));
  const blob = await res.blob();
  return new File([blob], a.name, { type: a.mimeType || blob.type });
}
