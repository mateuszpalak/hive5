import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FeaturePlatform, FeaturesResponse, PreviewFeatureState } from '@hive/contracts';
import { useSession } from '@/app/session';
import { platform } from '@/platform';
import { api } from './api';
import { useWsEvent } from './hooks';

/**
 * PLAN §15.1 p.7 — preview features in the web client.
 *
 *   const canvas = useFeature('channel-canvas');
 *   <FeatureGate id="inbox" fallback={null}><InboxTab /></FeatureGate>
 *
 * The server resolves org flag + own toggle + default; the client adds its platform. Unknown ids
 * and the loading state count as OFF, so a preview never flashes on.
 */

export const featureKeys = {
  all: (orgId: string) => ['core', 'features', orgId] as const,
};

export function currentFeaturePlatform(): FeaturePlatform {
  return platform.kind;
}

/** Effective state of every preview feature for the signed-in person (on this platform). */
export function useFeatures(): { features: PreviewFeatureState[]; isLoading: boolean } {
  const { org, user } = useSession();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: featureKeys.all(org.id),
    queryFn: () => api.get<FeaturesResponse>(`/api/features?platform=${currentFeaturePlatform()}`),
    staleTime: 5 * 60_000,
  });
  useWsEvent('features.changed', (p) => {
    if (p.orgId === org.id) void qc.invalidateQueries({ queryKey: featureKeys.all(org.id) });
  });
  useWsEvent('user.settings.changed', (p) => {
    if (p.userId === user.id) void qc.invalidateQueries({ queryKey: featureKeys.all(org.id) });
  });
  return { features: query.data?.features ?? [], isLoading: query.isLoading };
}

export function isFeatureOn(features: readonly PreviewFeatureState[], id: string): boolean {
  return features.find((f) => f.id === id)?.enabled ?? false;
}

/** Full state of one preview feature (undefined while loading / for unknown ids). */
export function useFeatureState(id: string): PreviewFeatureState | undefined {
  return useFeatures().features.find((f) => f.id === id);
}

/** Is the preview feature `id` on for me here? */
export function useFeature(id: string): boolean {
  return isFeatureOn(useFeatures().features, id);
}

export function FeatureGate({ id, children, fallback = null }: { id: string; children: ReactNode; fallback?: ReactNode }) {
  return <>{useFeature(id) ? children : fallback}</>;
}
