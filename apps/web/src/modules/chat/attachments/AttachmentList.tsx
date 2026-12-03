import { memo, useState } from 'react';
import { Download, ExternalLink, ImageOff } from 'lucide-react';
import type { Attachment, Id } from '@hive/contracts';
import { Button, cn, usePresence } from '@/ui';
import { downloadAttachment, openAttachment } from './actions';
import { FileIcon } from './FileIcon';
import { formatBytes, isPlayable, isPreviewableImage, kindLabel } from './files';
import { Lightbox } from './Lightbox';
import { useAttachmentSrc } from './useAttachmentSrc';
import { chatAttachmentMessages } from './messages';

const { t: tr } = chatAttachmentMessages;

/** Files of a message: image tiles (lightbox), inline players for audio/video, cards for the rest. */
export const AttachmentList = memo(function AttachmentList({ attachments, highlightIds, className }: { attachments: Attachment[]; highlightIds?: Id[]; className?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  // the viewer keeps its image while it fades out
  const [shownIndex, setShownIndex] = useState(0);
  if (open !== null && open !== shownIndex) setShownIndex(open);
  const lightbox = usePresence(open !== null);
  if (!attachments.length) return null;
  const images = attachments.filter(isPreviewableImage);
  const others = attachments.filter((a) => !isPreviewableImage(a));
  const highlighted = new Set(highlightIds ?? []);
  return (
    <div className={cn('mt-1.5 space-y-1.5', className)} data-testid="attachments">
      {images.length > 0 && (
        <div className={cn('flex flex-wrap gap-1.5', images.length === 1 && 'block')}>
          {images.map((a, i) => (
            <ImageTile key={a.id} attachment={a} single={images.length === 1} highlighted={highlighted.has(a.id)} onOpen={() => setOpen(i)} />
          ))}
        </div>
      )}
      {others.map((a) => {
        const play = isPlayable(a);
        return play ? <MediaPlayer key={a.id} attachment={a} kind={play} /> : <FileCard key={a.id} attachment={a} highlighted={highlighted.has(a.id)} />;
      })}
      {lightbox.mounted && <Lightbox images={images} index={open ?? shownIndex} onIndex={setOpen} onClose={() => setOpen(null)} state={lightbox.state} presenceRef={lightbox.ref} />}
    </div>
  );
});

function fitSize(a: Attachment, max: { w: number; h: number }): { width: number; height: number } | null {
  if (!a.width || !a.height) return null;
  const scale = Math.min(max.w / a.width, max.h / a.height, 1);
  return { width: Math.max(Math.round(a.width * scale), 48), height: Math.max(Math.round(a.height * scale), 48) };
}

function ImageTile({ attachment: a, single, highlighted, onOpen }: { attachment: Attachment; single: boolean; highlighted: boolean; onOpen: () => void }) {
  const { src, error } = useAttachmentSrc(a.thumbnailUrl ?? a.url);
  const size = single ? fitSize(a, { w: 360, h: 280 }) : null;
  return (
    <button
      type="button"
      onClick={onOpen}
      title={a.name}
      aria-label={tr('preview', { name: a.name })}
      className={cn(
        'group/img relative block max-w-full overflow-hidden rounded-lg border border-border bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring',
        single ? 'max-h-72' : 'size-28 sm:size-32',
        highlighted && 'ring-2 ring-accent',
      )}
      style={single ? (size ? { width: size.width, height: size.height } : { width: 240, height: 160 }) : undefined}
    >
      {src ? (
        <img src={src} alt={a.name} loading="lazy" decoding="async" className="size-full object-cover transition-transform group-hover/img:scale-[1.02]" />
      ) : error ? (
        <span className="grid size-full place-items-center text-subtle">
          <ImageOff className="size-5" />
        </span>
      ) : (
        <span className="block size-full animate-pulse bg-surface-3" />
      )}
    </button>
  );
}

function MediaPlayer({ attachment: a, kind }: { attachment: Attachment; kind: 'video' | 'audio' }) {
  const { src } = useAttachmentSrc(a.url);
  return (
    <div className="max-w-md rounded-lg border border-border bg-surface p-2">
      <div className="mb-1 flex items-center gap-2 text-xs text-muted">
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{a.name}</span>
        <span className="shrink-0">{formatBytes(a.size)}</span>
        <Button variant="ghost" size="icon-sm" aria-label={tr('downloadName', { name: a.name })} title={tr('download')} onClick={() => void downloadAttachment(a)}>
          <Download className="size-4" />
        </Button>
      </div>
      {src && (kind === 'video' ? <video src={src} controls preload="metadata" className="max-h-72 w-full rounded-md bg-black" /> : <audio src={src} controls preload="metadata" className="w-full" />)}
    </div>
  );
}

export function FileCard({ attachment: a, highlighted }: { attachment: Attachment; highlighted?: boolean }) {
  const openable = a.mimeType === 'application/pdf' || a.mimeType.startsWith('text/plain') || a.mimeType === 'text/markdown' || a.mimeType === 'text/csv';
  return (
    <div className={cn('flex max-w-md items-center gap-3 rounded-lg border border-border bg-surface px-2.5 py-2', highlighted && 'border-accent ring-1 ring-accent')}>
      <FileIcon mimeType={a.mimeType} name={a.name} />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          className="block max-w-full truncate text-left text-sm font-medium text-fg hover:underline"
          title={a.name}
          onClick={() => void (openable ? openAttachment(a) : downloadAttachment(a))}
        >
          {a.name}
        </button>
        <div className="truncate text-xs text-subtle">
          {kindLabel(a)} · {formatBytes(a.size)}
        </div>
      </div>
      {openable && (
        <Button variant="ghost" size="icon-sm" aria-label={tr('openName', { name: a.name })} title={tr('open')} onClick={() => void openAttachment(a)}>
          <ExternalLink className="size-4" />
        </Button>
      )}
      <Button variant="ghost" size="icon-sm" aria-label={tr('downloadName', { name: a.name })} title={tr('download')} onClick={() => void downloadAttachment(a)}>
        <Download className="size-4" />
      </Button>
    </div>
  );
}
