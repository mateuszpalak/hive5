import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_MESSAGE_MAX, type Attachment } from '@hive/contracts';
import { formatNumber } from '@/shell';
import { chatAttachmentMessages } from './messages';
const { t: tr } = chatAttachmentMessages;

/** Attachment helpers shared by the composer, messages, lightbox and search (no React). */

export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'archive' | 'sheet' | 'doc' | 'other';

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  const oneDecimal = (v: number) => formatNumber(Math.round(v * 10) / 10, { maximumFractionDigits: 1 });
  if (n < 1024 * 1024 * 1024) return `${oneDecimal(n / (1024 * 1024))} MB`;
  return `${formatNumber(n / (1024 * 1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`;
}

export function fileKind(mimeType: string, name = ''): FileKind {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType === 'application/pdf') return 'pdf';
  if (/spreadsheet|ms-excel|text\/csv/.test(mimeType) || ['xls', 'xlsx', 'ods', 'csv'].includes(ext)) return 'sheet';
  if (/wordprocessing|msword|opendocument\.text|rtf/.test(mimeType) || ['doc', 'docx', 'odt'].includes(ext)) return 'doc';
  if (/zip|tar|gzip|7z|rar|bzip|xz/.test(mimeType)) return 'archive';
  if (mimeType.startsWith('text/') || /json|yaml|toml|xml|sql|ndjson/.test(mimeType)) return 'text';
  return 'other';
}

/** Short label of the type ("PNG image", "PDF document" …) in the active language. */
export function kindLabel(a: Pick<Attachment, 'mimeType' | 'name'>): string {
  const ext = (a.name.includes('.') ? a.name.split('.').pop() : '')?.toUpperCase() ?? '';
  switch (fileKind(a.mimeType, a.name)) {
    case 'image':
      return ext ? tr('kind.imageExt', { ext }) : tr('kind.image');
    case 'video':
      return tr('kind.video');
    case 'audio':
      return tr('kind.audio');
    case 'pdf':
      return tr('kind.pdf');
    case 'sheet':
      return ext ? tr('kind.sheetExt', { ext }) : tr('kind.sheet');
    case 'doc':
      return ext ? tr('kind.docExt', { ext }) : tr('kind.doc');
    case 'archive':
      return ext ? tr('kind.archiveExt', { ext }) : tr('kind.archive');
    case 'text':
      return ext ? tr('kind.fileExt', { ext }) : tr('kind.text');
    default:
      return ext ? tr('kind.fileExt', { ext }) : tr('kind.file');
  }
}

const RASTER = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'];

/** Shown as an image tile (and in the lightbox). SVG never: it is served as a download. */
export function isPreviewableImage(a: Pick<Attachment, 'mimeType' | 'thumbnailUrl'>): boolean {
  return !!a.thumbnailUrl || RASTER.includes(a.mimeType);
}

export function isPlayable(a: Pick<Attachment, 'mimeType'>): 'video' | 'audio' | null {
  if (/^video\/(mp4|webm|quicktime)$/.test(a.mimeType)) return 'video';
  if (a.mimeType.startsWith('audio/')) return 'audio';
  return null;
}

/** Files from a paste/drop. Pasted screenshots get a readable name. */
export function filesFromDataTransfer(dt: DataTransfer | null, now = new Date()): File[] {
  if (!dt) return [];
  const out: File[] = [];
  const list = dt.files?.length ? Array.from(dt.files) : Array.from(dt.items ?? []).flatMap((i) => (i.kind === 'file' ? [i.getAsFile()].filter((f): f is File => !!f) : []));
  for (const f of list) {
    if (f.name && f.name !== 'image.png') {
      out.push(f);
      continue;
    }
    out.push(pastedFile(f, out.length, now));
  }
  return out;
}

/** A pasted image without a real name ("image.png", a clipboard blob) gets "Pasted image <time>". */
export function pastedFile(blob: Blob, index: number, now = new Date()): File {
  const ext =
    blob.type
      .split('/')[1]
      ?.replace('jpeg', 'jpg')
      .replace(/[^a-z0-9]/g, '') || 'png';
  const stamp = now.toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '.');
  return new File([blob], `${tr('pasted', { stamp })}${index ? ` (${index + 1})` : ''}.${ext}`, { type: blob.type, lastModified: blob instanceof File ? blob.lastModified : now.getTime() });
}

/** "Attach, Image from the clipboard": only where the async clipboard can read images. */
export function canReadClipboardImages(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.clipboard?.read === 'function' && typeof ClipboardItem !== 'undefined';
}

/** The images on the clipboard (asks for permission where the browser does); [] when there are none. */
export async function clipboardImages(now = new Date()): Promise<File[]> {
  const out: File[] = [];
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((t) => t.startsWith('image/'));
    if (type) out.push(pastedFile(await item.getType(type), out.length, now));
  }
  return out;
}

export function hasFiles(dt: DataTransfer | null): boolean {
  return !!dt && Array.from(dt.types ?? []).includes('Files');
}

export interface UploadLimits {
  maxBytes: number;
  perMessage: number;
}

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = { maxBytes: ATTACHMENT_MAX_BYTES, perMessage: ATTACHMENTS_PER_MESSAGE_MAX };

/** Split files into accepted ones and rejections (size, count) before uploading. */
export function checkFiles(files: File[], limits: UploadLimits, alreadyAttached: number): { accepted: File[]; rejected: { name: string; reason: string }[] } {
  const accepted: File[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const f of files) {
    if (f.size > limits.maxBytes) rejected.push({ name: f.name, reason: tr('tooBig', { size: formatBytes(limits.maxBytes) }) });
    else if (alreadyAttached + accepted.length >= limits.perMessage) rejected.push({ name: f.name, reason: tr('tooMany', { count: limits.perMessage }) });
    else accepted.push(f);
  }
  return { accepted, rejected };
}
