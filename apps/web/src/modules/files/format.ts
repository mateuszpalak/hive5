import type { Attachment } from '@hive/contracts';
import { formatDateParts, formatNumber, formatTime } from '@/shell';
import { filesMessages } from './messages';
import type { FileItem } from './types';

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${formatNumber(Math.round((n / (1024 * 1024)) * 10) / 10, { maximumFractionDigits: 1 })} MB`;
}

export function postedLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? filesMessages.t('today', { time: formatTime(d) }) : formatDateParts(d, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function placeLabel(item: Pick<FileItem, 'channel'>): string {
  return item.channel.kind === 'public' || item.channel.kind === 'private' ? `#${item.channel.name}` : filesMessages.t('directMessage');
}

export function isImage(a: Pick<Attachment, 'mimeType' | 'thumbnailUrl'>): boolean {
  return !!a.thumbnailUrl || /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(a.mimeType);
}

/** "/chat/<channel>?thread=…&message=…" target of "Show in the conversation". */
export function messageSearch(item: Pick<FileItem, 'messageId' | 'threadId'>): { message: string; thread?: string } {
  return { message: item.messageId, ...(item.threadId ? { thread: item.threadId } : {}) };
}
