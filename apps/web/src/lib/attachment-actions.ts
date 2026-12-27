import { errorMessage, type Attachment } from '@hive/contracts';
import { platform } from '@/platform';
import { toast } from '@/ui';
import { apiUrl } from './api';

export interface AttachmentActionOptions {
  getLink: (id: string, opts: { download?: boolean }) => Promise<{ url: string }>;
  failedTitle: string;
}

export async function downloadAttachment(a: Attachment, { getLink, failedTitle }: AttachmentActionOptions): Promise<void> {
  try {
    if (platform.isNative) {
      const { url } = await getLink(a.id, { download: true });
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
    toast.error(failedTitle, { description: errorMessage(err) });
  }
}

export async function openAttachment(a: Attachment, { getLink, failedTitle }: AttachmentActionOptions): Promise<void> {
  try {
    if (platform.isNative) {
      const { url } = await getLink(a.id, {});
      await platform.openExternal(url);
      return;
    }
    window.open(apiUrl(a.url), '_blank', 'noopener,noreferrer');
  } catch (err) {
    toast.error(failedTitle, { description: errorMessage(err) });
  }
}
