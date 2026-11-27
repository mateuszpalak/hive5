import { useEffect } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowLeft, FileText, FlaskConical } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type Id } from '@hive/contracts';
import { useFeature, useFeatureState } from '@/shell';
import { Button, EmptyState, cn } from '@/ui';
import { useCanvas } from './api';
import { ChannelCanvas } from './ChannelCanvas';
import { canvasPanel, useCanvasPanelOpen } from './store';

/**
 * Header button of the channel view: opens / closes the canvas side panel. Renders nothing when
 * the preview feature „Dokument kanału” is off. Mount next to the other header buttons:
 *
 *   <ChannelCanvasButton channelId={channel.id} />
 */
export function ChannelCanvasButton({ channelId, className }: { channelId: Id; className?: string }) {
  const enabled = useFeature(PREVIEW_FEATURE_IDS.canvas);
  const open = useCanvasPanelOpen(channelId);
  const q = useCanvas(channelId, enabled);
  if (!enabled) return null;
  const hasContent = (q.data?.canvas.body.trim() ?? '') !== '';
  return (
    <Button
      variant={open ? 'secondary' : 'ghost'}
      size="icon-sm"
      aria-label={open ? 'Zamknij dokument kanału' : 'Otwórz dokument kanału'}
      aria-pressed={open}
      title="Dokument kanału"
      className={cn('relative', className)}
      onClick={() => canvasPanel.toggle(channelId)}
    >
      <FileText className="size-4" />
      {hasContent && !open && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-accent" aria-hidden />}
    </Button>
  );
}

/**
 * Side panel with the canvas, shown while the header button is on (full screen on phones).
 * Mount as the last child of the channel view's flex row:
 *
 *   <ChannelCanvasDock channelId={channel.id} channelName={channel.name} />
 */
export function ChannelCanvasDock({ channelId, channelName }: { channelId: Id; channelName?: string }) {
  const enabled = useFeature(PREVIEW_FEATURE_IDS.canvas);
  const open = useCanvasPanelOpen(channelId);
  if (!enabled || !open) return null;
  return (
    <aside
      aria-label="Dokument kanału"
      className="fixed inset-0 z-40 flex flex-col bg-surface md:static md:z-auto md:w-[30rem] md:shrink-0 md:border-l md:border-border lg:w-[36rem]"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <ChannelCanvas channelId={channelId} {...(channelName ? { channelName } : {})} layout="panel" onClose={() => canvasPanel.set(null)} />
      <div className="hidden shrink-0 border-t border-border px-4 py-2 text-right md:block">
        <Link to="/canvas/$channelId" params={{ channelId }} className="text-xs text-info hover:underline">
          Otwórz na całej stronie
        </Link>
      </div>
    </aside>
  );
}

/** /canvas/$channelId — the canvas as a full page. */
export function CanvasPage() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const enabled = useFeature(PREVIEW_FEATURE_IDS.canvas);
  const state = useFeatureState(PREVIEW_FEATURE_IDS.canvas);
  const orgOff = state ? !state.orgEnabled : false;
  // the page replaces the side panel
  useEffect(() => {
    if (canvasPanel.isOpen(channelId)) canvasPanel.set(null);
  }, [channelId]);
  if (!enabled) {
    return (
      <EmptyState
        className="h-full"
        icon={<FlaskConical />}
        title="Dokument kanału jest funkcją w podglądzie"
        description={orgOff ? 'Administrator wyłączył dokument kanału w tej organizacji.' : 'Włącz go w Ustawienia → Eksperymentalne.'}
        action={
          orgOff ? undefined : (
            <Link to="/settings" className="text-sm text-info hover:underline">
              Przejdź do ustawień
            </Link>
          )
        }
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mx-auto w-full max-w-6xl px-4 pt-3 sm:px-6">
        <Link to="/chat/$channelId" params={{ channelId }} className="inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
          <ArrowLeft className="size-4" /> Wróć do kanału
        </Link>
      </div>
      <ChannelCanvas channelId={channelId} layout="page" />
    </div>
  );
}
