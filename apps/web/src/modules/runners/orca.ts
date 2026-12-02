/**
 * PLQ-544 (D54): Orca sessions of my own devices: the list hook, the preview link and the Notice
 * Island entries. Import only: Hive5 shows what Orca reports, read-only; the person answers the
 * agent in Orca (no live view, no typing from Hive5).
 */
import { PREVIEW_FEATURE_IDS, type DeviceLocalSessions, type LocalSessionsResponse } from '@hive/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, useFeature, useServerCapability, useSession, useWsEvent, type IslandNotice } from '@/shell';
import { localSessionsKey } from './herdr-live';
import { orcaMessages } from './orca.messages';

const { t } = orcaMessages;

/** the in-app path of an Orca session's preview (also the Notice Island link) */
export function orcaPreviewLink(deviceId: string, sessionId: string): string {
  return `/orca/${deviceId}/${encodeURIComponent(sessionId)}`;
}

/** under the herdr key, so one invalidation (device changes, settings) refreshes both tools */
export const orcaSessionsKey = (orgId: string) => [...localSessionsKey(orgId), 'orca'] as const;

/**
 * Orca sessions of the user's own devices (only devices with "Show sessions from Orca" on).
 * Nothing is asked for while the experimental Orca feature is off (D54) or the server does not
 * know Orca.
 */
export function useOrcaSessions(opts: { enabled?: boolean } = {}) {
  const { org } = useSession();
  const orca = useFeature(PREVIEW_FEATURE_IDS.orca);
  const server = useServerCapability('orca-import') === true;
  const on = orca && server;
  const qc = useQueryClient();
  useWsEvent('runner.local_sessions.changed', (e) => {
    if (e.source === undefined || e.source === 'orca') void qc.invalidateQueries({ queryKey: orcaSessionsKey(org.id) });
  });
  const query = useQuery({
    queryKey: orcaSessionsKey(org.id),
    queryFn: async () => (await api.get<LocalSessionsResponse>('/api/runners/local-sessions?source=orca')).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
    enabled: on && (opts.enabled ?? true),
  });
  return { ...query, data: on ? query.data : undefined };
}

export const orcaNoticeKey = (deviceId: string, sessionId: string) => `orca:${deviceId}:${sessionId}`;

/** a sticky notice for every Orca agent that waits for the person (answered in Orca) */
export function blockedOrcaNotices(devices: readonly DeviceLocalSessions[], now = new Date()): IslandNotice[] {
  const out: IslandNotice[] = [];
  for (const d of devices) {
    for (const s of d.sessions) {
      if (s.status !== 'blocked' || s.source !== 'orca') continue;
      out.push({
        key: orcaNoticeKey(d.deviceId, s.id),
        kind: 'orca',
        sticky: true,
        title: t('notice.waiting', { agent: s.agent ?? t('notice.agent') }),
        body: [s.title, d.deviceName].filter(Boolean).join(' · '),
        link: orcaPreviewLink(d.deviceId, s.id),
        createdAt: now.toISOString(),
      });
    }
  }
  return out;
}
