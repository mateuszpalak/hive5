import { EXTERNAL_WORKSPACE_FEATURES, localSessionsResponseSchema, type DeviceLocalSessions, type ExternalWorkspaceSource } from '@hive/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, useFeature, useServerCapability, useSession, useWsEvent, type IslandNotice } from '@/shell';
import { herdrMessages } from './herdr.messages';
import { orcaMessages } from './orca.messages';
import { rexMessages } from './rex.messages';

interface Tool {
  name: string;
  requiredCapability: 'orca-import' | 'rex' | null;
  refreshesOn: (changed: ExternalWorkspaceSource | undefined) => boolean;
  refreshesOnDeviceChange: boolean;
  tKey: (key: 'notice.waiting' | 'notice.agent', params?: Readonly<Record<string, string>>) => string;
}

export const TOOLS: Record<ExternalWorkspaceSource, Tool> = {
  herdr: { name: 'herdr', requiredCapability: null, refreshesOn: () => true, refreshesOnDeviceChange: true, tKey: herdrMessages.tKey },
  orca: { name: 'Orca', requiredCapability: 'orca-import', refreshesOn: (changed) => changed === undefined || changed === 'orca', refreshesOnDeviceChange: false, tKey: orcaMessages.tKey },
  rex: { name: 'Rex', requiredCapability: 'rex', refreshesOn: (changed) => changed === 'rex', refreshesOnDeviceChange: false, tKey: rexMessages.tKey },
};

export function toolSessionLink(source: ExternalWorkspaceSource, deviceId: string, sessionId: string): string {
  return `/${source}/${deviceId}/${encodeURIComponent(sessionId)}`;
}

export function toolSessionsKey(orgId: string, source: ExternalWorkspaceSource): readonly string[] {
  const allTools = ['runners', 'local-sessions', orgId];
  return source === 'herdr' ? allTools : [...allTools, source];
}

export function useToolSessions(source: ExternalWorkspaceSource, opts: { enabled?: boolean } = {}) {
  const { org } = useSession();
  const tool = TOOLS[source];
  const feature = useFeature(EXTERNAL_WORKSPACE_FEATURES[source]);
  const capability = useServerCapability(tool.requiredCapability ?? 'herdr');
  const on = feature && (tool.requiredCapability === null || capability === true);
  const qc = useQueryClient();
  const queryKey = toolSessionsKey(org.id, source);
  useWsEvent('runner.local_sessions.changed', (e) => {
    if (tool.refreshesOn(e.source)) void qc.invalidateQueries({ queryKey });
  });
  useWsEvent('runner.device.changed', () => {
    if (tool.refreshesOnDeviceChange) void qc.invalidateQueries({ queryKey });
  });
  const query = useQuery({
    queryKey,
    queryFn: async () => (await api.get(`/api/runners/local-sessions${source === 'herdr' ? '' : `?source=${source}`}`, localSessionsResponseSchema)).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
    enabled: on && (opts.enabled ?? true),
  });
  return { ...query, data: on ? query.data : undefined };
}

export function blockedNotices(source: ExternalWorkspaceSource, devices: readonly DeviceLocalSessions[], now = new Date()): IslandNotice[] {
  const { tKey } = TOOLS[source];
  return devices.flatMap((d) =>
    d.sessions
      .filter((s) => s.status === 'blocked' && s.source === source)
      .map((s) => ({
        key: `${source}:${d.deviceId}:${s.id}`,
        kind: source,
        sticky: true,
        title: tKey('notice.waiting', { agent: s.agent ?? tKey('notice.agent') }),
        body: [s.title, d.deviceName].filter(Boolean).join(' · '),
        link: toolSessionLink(source, d.deviceId, s.id),
        createdAt: now.toISOString(),
      })),
  );
}
