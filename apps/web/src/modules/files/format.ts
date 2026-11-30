import type { Attachment } from '@hive/contracts';
import type { FileItem } from './types';

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace('.0', '').replace('.', ',')} MB`;
}

const dateFmt = new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('pl-PL', { hour: '2-digit', minute: '2-digit' });

export function postedLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? `dziś, ${timeFmt.format(d)}` : dateFmt.format(d);
}

export function placeLabel(item: Pick<FileItem, 'channel'>): string {
  return item.channel.kind === 'public' || item.channel.kind === 'private' ? `#${item.channel.name}` : 'wiadomość prywatna';
}

export function isImage(a: Pick<Attachment, 'mimeType' | 'thumbnailUrl'>): boolean {
  return !!a.thumbnailUrl || /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(a.mimeType);
}

/** "/chat/<channel>?thread=…&message=…" target of "Show in the conversation". */
export function messageSearch(item: Pick<FileItem, 'messageId' | 'threadId'>): { message: string; thread?: string } {
  return { message: item.messageId, ...(item.threadId ? { thread: item.threadId } : {}) };
}
