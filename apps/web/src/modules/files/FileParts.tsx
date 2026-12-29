import { File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo } from 'lucide-react';
import type { Attachment } from '@hive/contracts';
import { useAttachmentSrc } from '@/shell';
import { cn, ListRow, ListTile } from '@/ui';
import { fileExtension, formatBytes, isImage, placeLabel, postedLabel } from './format';
import { filesMessages } from './messages';
import type { FileItem } from './types';

function kindIcon(m: string) {
  if (m.startsWith('image/')) return FileImage;
  if (m.startsWith('video/')) return FileVideo;
  if (m.startsWith('audio/')) return FileAudio;
  if (m === 'application/pdf' || /word|opendocument\.text/.test(m)) return FileText;
  if (/sheet|excel|csv/.test(m)) return FileSpreadsheet;
  if (/zip|tar|gzip|7z|rar/.test(m)) return FileArchive;
  if (m.startsWith('text/') || /json|yaml|xml/.test(m)) return FileCode;
  return File;
}

export function KindIcon({ a, className }: { a: Pick<Attachment, 'mimeType'>; className?: string }) {
  const Icon = kindIcon(a.mimeType);
  return <Icon className={className} aria-hidden />;
}

export function ExtChip({ a, className }: { a: Pick<Attachment, 'name' | 'mimeType'>; className?: string }) {
  return <span className={cn('inline-flex h-[22px] items-center rounded-xs border border-line-strong bg-bg px-1.5 font-mono text-xs text-muted', className)}>{fileExtension(a)}</span>;
}

interface FileEntryProps {
  item: FileItem;
  author: string;
  selected: boolean;
  onSelect: () => void;
}

export function FileRow({ item, author, selected, onSelect }: FileEntryProps) {
  const { t } = filesMessages.useT();
  const a = item.attachment;
  const { src: thumb } = useAttachmentSrc(isImage(a) ? (a.thumbnailUrl ?? a.url) : null);
  return (
    <ListRow
      onClick={onSelect}
      label={t('select', { name: a.name })}
      selected={selected}
      leading={
        thumb ? (
          <img src={thumb} alt={a.name} loading="lazy" className="size-10 rounded-lg object-cover" />
        ) : (
          <ListTile>
            <KindIcon a={a} />
          </ListTile>
        )
      }
      title={a.name}
      description={t('authorIn', { author, place: placeLabel(item) })}
      meta={
        <span className="tabular-nums max-sm:hidden">
          {formatBytes(a.size)} · {postedLabel(item.postedAt)}
        </span>
      }
    />
  );
}

export function FileTile({ item, author, selected, onSelect }: FileEntryProps) {
  const { t } = filesMessages.useT();
  const a = item.attachment;
  const image = isImage(a);
  const { src: thumb } = useAttachmentSrc(image ? (a.thumbnailUrl ?? a.url) : null);
  const place = placeLabel(item);
  return (
    <li
      aria-current={selected || undefined}
      className={cn(
        'group relative flex min-w-0 flex-col overflow-hidden rounded-lg border bg-panel transition-colors motion-reduce:transition-none',
        selected ? 'border-honey shadow-ring-honey' : 'border-line hover:border-line-strong',
      )}
    >
      <div className="relative grid h-28 w-full shrink-0 place-items-center overflow-hidden border-b border-line bg-raised">
        {image && thumb ? <img src={thumb} alt={a.name} loading="lazy" className="absolute inset-0 size-full object-cover" /> : <ExtChip a={a} />}
      </div>
      <div className="min-w-0 px-2.5 py-2 leading-snug">
        <button
          type="button"
          onClick={onSelect}
          aria-label={t('select', { name: a.name })}
          className="block w-full truncate text-left text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring"
          title={a.name}
        >
          {a.name}
        </button>
        <span className="block truncate text-small text-muted" title={t('authorIn', { author, place })}>
          {t('authorIn', { author, place })}
        </span>
      </div>
    </li>
  );
}
