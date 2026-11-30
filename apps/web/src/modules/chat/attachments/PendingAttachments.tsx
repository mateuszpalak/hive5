import { AlertCircle, X } from 'lucide-react';
import { cn } from '@/ui';
import { FileIcon } from './FileIcon';
import { formatBytes } from './files';
import type { PendingUpload } from './usePendingUploads';
import { chatAttachmentMessages } from './messages';

const { t: tr } = chatAttachmentMessages;

/** Chips of files attached in the composer (preview, progress, error, remove). */
export function PendingAttachments({ items, onRemove }: { items: PendingUpload[]; onRemove: (key: string) => void }) {
  if (!items.length) return null;
  return (
    <ul className="flex flex-wrap gap-2 px-1 pt-1 pb-1.5" aria-label={tr('pending.list')}>
      {items.map((i) => (
        <li
          key={i.key}
          className={cn(
            'relative flex h-14 max-w-[15rem] min-w-0 items-center gap-2 overflow-hidden rounded-lg border bg-surface-2 pr-8 pl-1.5',
            i.status === 'error' ? 'border-danger/60' : 'border-border',
          )}
          title={i.error ? `${i.name}: ${i.error}` : i.name}
        >
          {i.previewUrl ? (
            <img src={i.previewUrl} alt="" className="size-11 shrink-0 rounded-md object-cover" />
          ) : (
            <FileIcon mimeType={i.attachment?.mimeType ?? i.mimeType} name={i.name} className="size-11" />
          )}
          <span className="min-w-0">
            <span className="block truncate text-xs font-medium text-fg">{i.name}</span>
            <span className={cn('flex items-center gap-1 text-[11px]', i.status === 'error' ? 'text-danger' : 'text-subtle')}>
              {i.status === 'error' ? (
                <>
                  <AlertCircle className="size-3 shrink-0" />
                  <span className="truncate">{i.error ?? tr('pending.error')}</span>
                </>
              ) : i.status === 'uploading' ? (
                tr('pending.uploading', { percent: Math.round(i.progress * 100) })
              ) : (
                formatBytes(i.size)
              )}
            </span>
          </span>
          {i.status === 'uploading' && (
            <span className="absolute inset-x-0 bottom-0 h-0.5 bg-surface-3" aria-hidden>
              <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round(i.progress * 100)}%` }} />
            </span>
          )}
          <button
            type="button"
            aria-label={tr('pending.remove', { name: i.name })}
            onClick={() => onRemove(i.key)}
            className="absolute top-1 right-1 grid size-6 place-items-center rounded-md text-muted hover:bg-surface-3 hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}
