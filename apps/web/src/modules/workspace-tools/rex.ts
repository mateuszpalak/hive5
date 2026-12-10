import { localSessionsResponseSchema, PREVIEW_FEATURE_IDS, type DeviceLocalSessions } from '@hive/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, useFeature, useServerCapability, useSession, useWsEvent, type IslandNotice } from '@/shell';
import { localSessionsKey } from './herdr-live';
import { rexMessages } from './rex.messages';

const { t } = rexMessages;

export function rexLink(deviceId: string, sessionId: string): string {
  return `/rex/${deviceId}/${encodeURIComponent(sessionId)}`;
}

export const rexSessionsKey = (orgId: string) => [...localSessionsKey(orgId), 'rex'] as const;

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
    queryFn: async () => (await api.get('/api/runners/local-sessions?source=rex', localSessionsResponseSchema)).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
    enabled: on && (opts.enabled ?? true),
  });
  return { ...query, data: on ? query.data : undefined };
}

export const rexNoticeKey = (deviceId: string, sessionId: string) => `rex:${deviceId}:${sessionId}`;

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
