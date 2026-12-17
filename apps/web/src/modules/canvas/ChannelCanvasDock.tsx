import { useEffect } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { FileText, FlaskConical } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type Id } from '@hive/contracts';
import { useChatChannels, useFeature, useFeatureState } from '@/shell';
import { Button, buttonClass, EmptyState, cn } from '@/ui';
import { useCanvas } from './api';
import { ChannelCanvas } from './ChannelCanvas';
import { canvasPanel, useCanvasPanelOpen } from './store';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

export function ChannelCanvasButton({ channelId, className }: { channelId: Id; className?: string }) {
  const enabled = useFeature(PREVIEW_FEATURE_IDS.canvas);
  const open = useCanvasPanelOpen(channelId);
  const q = useCanvas(channelId, enabled);
  if (!enabled) return null;
  const hasContent = (q.data?.canvas.body.trim() ?? '') !== '';
  return (
    <Button
      variant={open ? 'secondary' : 'ghost'}
      size="icon"
      aria-label={open ? t('closeChannelDocument') : t('openChannelDocument')}
      aria-pressed={open}
      title={t('channelDocument')}
      className={cn('relative', !open && 'text-muted', className)}
      onClick={() => canvasPanel.toggle(channelId)}
    >
      <FileText className="size-4" />
      {hasContent && !open && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-accent" aria-hidden />}
    </Button>
  );
}

export function ChannelCanvasDock({ channelId, channelName }: { channelId: Id; channelName?: string }) {
  const enabled = useFeature(PREVIEW_FEATURE_IDS.canvas);
  const open = useCanvasPanelOpen(channelId);
  if (!enabled || !open) return null;
  return (
    <aside
      aria-label={t('channelDocument')}
      className="fixed inset-0 z-40 flex flex-col bg-surface md:static md:z-auto md:w-[30rem] md:shrink-0 md:border-l md:border-border lg:w-[36rem]"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <ChannelCanvas channelId={channelId} {...(channelName ? { channelName } : {})} layout="panel" onClose={() => canvasPanel.set(null)} />
      <div className="hidden shrink-0 border-t border-border-faint px-4 py-2 text-right md:block">
        <Link to="/canvas/$channelId" params={{ channelId }} className="text-xs text-link">
          {t('openFullPage')}
        </Link>
      </div>
    </aside>
  );
}

export function CanvasPage() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const enabled = useFeature(PREVIEW_FEATURE_IDS.canvas);
  const state = useFeatureState(PREVIEW_FEATURE_IDS.canvas);
  const channelName = useChatChannels().data?.find((c) => c.id === channelId)?.name;
  const orgOff = state ? !state.orgEnabled : false;
  useEffect(() => {
    if (canvasPanel.isOpen(channelId)) canvasPanel.set(null);
  }, [channelId]);
  if (!enabled) {
    return (
      <EmptyState
        className="h-full"
        icon={<FlaskConical />}
        title={t('previewFeature')}
        description={orgOff ? t('orgOff') : t('enableHint')}
        action={
          <>
            {!orgOff && (
              <Link to="/settings" className={buttonClass({ variant: 'primary' })}>
                {t('goToSettings')}
              </Link>
            )}
            <Link to="/chat/$channelId" params={{ channelId }} className={buttonClass({ variant: 'secondary' })}>
              {t('backToChannel')}
            </Link>
          </>
        }
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ChannelCanvas channelId={channelId} {...(channelName ? { channelName } : {})} layout="page" />
    </div>
  );
}
