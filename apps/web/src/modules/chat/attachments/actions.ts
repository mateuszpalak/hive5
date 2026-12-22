import type { Attachment } from '@hive/contracts';
import { downloadAttachment as downloadWith, fetchAttachment, openAttachment as openWith } from '@/shell';
import { chatApi } from '../api';
import { chatAttachmentMessages } from './messages';

const { t: tr } = chatAttachmentMessages;

export const downloadAttachment = (a: Attachment): Promise<void> => downloadWith(a, { getLink: chatApi.attachmentLink, failedTitle: tr('downloadFailed') });

export const openAttachment = (a: Attachment): Promise<void> => openWith(a, { getLink: chatApi.attachmentLink, failedTitle: tr('openFailed') });

export async function fetchAttachmentFile(a: Pick<Attachment, 'url' | 'name' | 'mimeType'>, signal?: AbortSignal): Promise<File> {
  const res = await fetchAttachment(a.url, signal);
  if (!res.ok) throw new Error(tr('fetchFailed', { status: res.status }));
  const blob = await res.blob();
  return new File([blob], a.name, { type: a.mimeType || blob.type });
}
