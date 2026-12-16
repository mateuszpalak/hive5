import type { Attachment } from '@hive/contracts';
import { apiUrl, platform } from '@/shell';
import { toast } from '@/ui';
import { filesApi } from './api';
import { filesMessages } from './messages';
import { errorMessage } from '@hive/contracts';

export async function download(a: Attachment) {
  try {
    if (platform.isNative) {
      const { url } = await filesApi.link(a.id, { download: true });
      await platform.openExternal(url);
      return;
    }
    const link = document.createElement('a');
    link.href = apiUrl(`${a.url}?download=1`);
    link.download = a.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch (err) {
    toast.error(filesMessages.t('downloadFailed'), { description: errorMessage(err) });
  }
}

export async function openOriginal(a: Attachment) {
  try {
    if (platform.isNative) await platform.openExternal((await filesApi.link(a.id, {})).url);
    else window.open(apiUrl(a.url), '_blank', 'noopener,noreferrer');
  } catch (err) {
    toast.error(filesMessages.t('openFailed'), { description: errorMessage(err) });
  }
}
