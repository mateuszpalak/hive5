import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Download, ExternalLink, X } from 'lucide-react';
import type { Attachment } from '@hive/contracts';
import { Button, Spinner, type PresenceState } from '@/ui';
import { downloadAttachment, openAttachment } from './actions';
import { formatBytes } from './files';
import { useAttachmentSrc } from './useAttachmentSrc';
import { chatAttachmentMessages } from './messages';

const { t: tr } = chatAttachmentMessages;

export interface LightboxProps {
  images: Attachment[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** 'closed' while it fades out (inert, focus already given back) */
  state?: PresenceState;
  /** the element `usePresence` watches (the viewer renders in a portal) */
  presenceRef?: Ref<HTMLDivElement>;
}

/** Full-screen image viewer: ←/→ (or swipe) between images, Esc closes, download / open original. */
export function Lightbox({ images, index, onIndex, onClose, state = 'open', presenceRef }: LightboxProps) {
  const open = state === 'open';
  const current = images[index];
  const closeRef = useRef<HTMLButtonElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const count = images.length;
  const go = useCallback((d: number) => count > 1 && onIndex((index + d + count) % count), [count, index, onIndex]);
  // `go` changes with the index and `onClose` is passed inline: the mount effect reads them from a
  // ref so it doesn't re-run (and move focus back to Close) on every render (PLQ-497)
  const latest = useRef({ go, onClose });
  useLayoutEffect(() => {
    latest.current = { go, onClose };
  });

  // the opener, read on the first render (before focus moves in)
  const [previous] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        latest.current.onClose();
      } else if (e.key === 'ArrowRight') latest.current.go(1);
      else if (e.key === 'ArrowLeft') latest.current.go(-1);
    };
    document.addEventListener('keydown', onKey, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [open, previous]);

  if (!current) return null;
  return createPortal(
    <div
      ref={presenceRef}
      role="dialog"
      aria-modal="true"
      data-state={state}
      inert={!open}
      aria-label={tr('lightbox.label', { name: current.name })}
      className="fixed inset-0 z-[60] flex motion-fade flex-col bg-black/90 text-white"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      onTouchStart={(e) => {
        const t = e.touches[0];
        touch.current = t ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchEnd={(e) => {
        const start = touch.current;
        const t = e.changedTouches[0];
        touch.current = null;
        if (!start || !t) return;
        const dx = t.clientX - start.x;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(t.clientY - start.y)) go(dx < 0 ? 1 : -1);
      }}
    >
      <div className="flex shrink-0 items-center gap-2 px-3 py-2" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{current.name}</div>
          <div className="text-xs text-white/60">
            {count > 1 ? tr('lightbox.position', { index: index + 1, count }) : ''}
            {current.width && current.height ? `${current.width}×${current.height} · ` : ''}
            {formatBytes(current.size)}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-white hover:bg-white/10"
          aria-label={tr('lightbox.original')}
          title={tr('lightbox.original')}
          onClick={() => void openAttachment(current)}
        >
          <ExternalLink className="size-4" />
        </Button>
        <Button variant="ghost" size="icon-sm" className="text-white hover:bg-white/10" aria-label={tr('download')} title={tr('download')} onClick={() => void downloadAttachment(current)}>
          <Download className="size-4" />
        </Button>
        <Button ref={closeRef} variant="ghost" size="icon-sm" className="text-white hover:bg-white/10" aria-label={tr('lightbox.close')} title={tr('lightbox.closeTitle')} onClick={onClose}>
          <X className="size-5" />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <LightboxImage key={current.id} attachment={current} />
        {count > 1 && (
          <>
            <button
              type="button"
              aria-label={tr('lightbox.prev')}
              onClick={() => go(-1)}
              className="absolute top-1/2 left-2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 hover:bg-black/70"
            >
              <ChevronLeft className="size-6" />
            </button>
            <button
              type="button"
              aria-label={tr('lightbox.next')}
              onClick={() => go(1)}
              className="absolute top-1/2 right-2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 hover:bg-black/70"
            >
              <ChevronRight className="size-6" />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

function LightboxImage({ attachment }: { attachment: Attachment }) {
  // the thumbnail shows instantly, the full image replaces it when loaded
  const thumb = useAttachmentSrc(attachment.thumbnailUrl ?? null);
  const full = useAttachmentSrc(attachment.url);
  const [loaded, setLoaded] = useState(false);
  if (full.error) return <p className="text-sm text-white/70">{tr('lightbox.loadFailed')}</p>;
  return (
    <div className="relative grid max-h-full max-w-full place-items-center">
      {!loaded && thumb.src && <img src={thumb.src} alt="" aria-hidden className="max-h-[calc(100dvh-7rem)] max-w-full object-contain blur-[1px]" />}
      {!loaded && !thumb.src && <Spinner />}
      {full.src && (
        <img
          src={full.src}
          alt={attachment.name}
          onLoad={() => setLoaded(true)}
          className={loaded ? 'max-h-[calc(100dvh-7rem)] max-w-full object-contain' : 'pointer-events-none absolute opacity-0'}
        />
      )}
    </div>
  );
}
