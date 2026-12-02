/**
 * PLQ-547 (D54): Rex sessions of my own devices, an experiment: the list hook, the session link and
 * the Notice Island entries. Hive5 shows what Rex reports (data, never instructions); a person may
 * watch a block live and type into it (D38), Hive5 never types on its own.
 */
import { PREVIEW_FEATURE_IDS, type DeviceLocalSessions, type LocalSessionsResponse } from '@hive/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, useFeature, useServerCapability, useSession, useWsEvent, type IslandNotice } from '@/shell';
import { localSessionsKey } from './herdr-live';
import { rexMessages } from './rex.messages';

const { t } = rexMessages;

/** the in-app path of a Rex session (also the Notice Island link) */
export function rexLink(deviceId: string, sessionId: string): string {
  return `/rex/${deviceId}/${encodeURIComponent(sessionId)}`;
}

/** under the herdr key, so one invalidation (device changes, settings) refreshes every tool */
export const rexSessionsKey = (orgId: string) => [...localSessionsKey(orgId), 'rex'] as const;

/**
 * Rex sessions of the user's own devices (only devices with "Show sessions from Rex" on). Nothing
 * is asked for while the experimental Rex feature is off (D54) or the server does not know Rex.
 */
export function useRexSessions(opts: { enabled?: boolean } = {}) {
  const { org } = useSession();
  const rex = useFeature(PREVIEW_FEATURE_IDS.rex);
  const server = useServerCapability('rex') === true;
  const on = rex && server;
  const qc = useQueryClient();
  useWsEvent('runner.local_sessions.changed', (e) => {
    if (e.source === 'rex') void qc.invalidateQueries({ queryKey: rexSessionsKey(org.id) });
  });
  const query = useQuery({
    queryKey: rexSessionsKey(org.id),
    queryFn: async () => (await api.get<LocalSessionsResponse>('/api/runners/local-sessions?source=rex')).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
    enabled: on && (opts.enabled ?? true),
  });
  return { ...query, data: on ? query.data : undefined };
}

export const rexNoticeKey = (deviceId: string, sessionId: string) => `rex:${deviceId}:${sessionId}`;

/** a sticky notice for every Rex agent that waits for the person */
export function blockedRexNotices(devices: readonly DeviceLocalSessions[], now = new Date()): IslandNotice[] {
  const out: IslandNotice[] = [];
  for (const d of devices) {
    for (const s of d.sessions) {
      if (s.status !== 'blocked' || s.source !== 'rex') continue;
      out.push({
        key: rexNoticeKey(d.deviceId, s.id),
        kind: 'rex',
        sticky: true,
        title: t('notice.waiting', { agent: s.agent ?? t('notice.agent') }),
        body: [s.title, d.deviceName].filter(Boolean).join(' · '),
        link: rexLink(d.deviceId, s.id),
        createdAt: now.toISOString(),
      });
    }
  }
  return out;
}
