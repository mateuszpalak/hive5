import { useQueryClient } from '@tanstack/react-query';
import { PREVIEW_FEATURE_IDS } from '@hive/contracts';
import { useFeature, useSession, useWsEvent } from '@/shell';
import { storeCanvas } from './api';

/** Live updates of loaded channel documents (`canvas.updated`). */
export function CanvasRealtime() {
  const qc = useQueryClient();
  const { org } = useSession();
  const enabled = useFeature(PREVIEW_FEATURE_IDS.canvas);
  useWsEvent(
    'canvas.updated',
    ({ canvas }) => {
      if (canvas.orgId === org.id) storeCanvas(qc, org.id, canvas.channelId, canvas);
    },
    enabled,
  );
  return null;
}
