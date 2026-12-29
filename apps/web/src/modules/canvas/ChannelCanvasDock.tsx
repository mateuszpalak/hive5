import { useEffect } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { FlaskConical } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type Id } from '@hive/contracts';
import { useChatChannels, useFeature, useFeatureState, type ChannelDocumentToggle } from '@/shell';
import { buttonClass, EmptyState } from '@/ui';
import { useCanvas } from './api';
import { ChannelCanvas } from './ChannelCanvas';
import { canvasPanel, useCanvasPanelOpen } from './store';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

export function useChannelDocument(channelId: Id): ChannelDocumentToggle | null {
  const enabled = useFeature(PREVIEW_FEATURE_IDS.canvas);
  const open = useCanvasPanelOpen(channelId);
  const q = useCanvas(channelId, enabled);
  if (!enabled) return null;
  return {
    label: open ? t('closeChannelDocument') : t('openChannelDocument'),
    hasContent: (q.data?.canvas.body.trim() ?? '') !== '',
    toggle: () => canvasPanel.toggle(channelId),
  };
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
