import type { Attachment } from '@hive/contracts';
import { downloadAttachment, openAttachment } from '@/shell';
import { filesApi } from './api';
import { filesMessages } from './messages';

export const download = (a: Attachment): Promise<void> => downloadAttachment(a, { getLink: filesApi.link, failedTitle: filesMessages.t('downloadFailed') });

export const openOriginal = (a: Attachment): Promise<void> => openAttachment(a, { getLink: filesApi.link, failedTitle: filesMessages.t('openFailed') });
