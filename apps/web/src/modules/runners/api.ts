import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  agentsResponseSchema,
  claudeCliSessionsResponseSchema,
  deviceResponseSchema,
  devicesResponseSchema,
  importClaudeSessionResponseSchema,
  orgMembersResponseSchema,
  pairingInfoResponseSchema,
  pairingPollResponseSchema,
  pairingStartResponseSchema,
  preferredDeviceResponseSchema,
  projectReposResponseSchema,
  projectsResponseSchema,
  registerDeviceResponseSchema,
  type DeviceHerdrSettings,
  type DeviceSandboxSettings,
  type DeviceWorkspaceSettings,
  type Id,
  type ProjectRepo,
} from '@hive/contracts';
import { api, platform, useServerCapability, useSession, useWsEvent } from '@/shell';
import type { PairingApi } from './pairing';

export const runnerKeys = {
  devices: (orgId: string) => ['runners', 'devices', orgId] as const,
  local: ['runners', 'local'] as const,
  localClaude: ['runners', 'local', 'claude'] as const,
  localRunner: ['runners', 'local', 'runner'] as const,
  pairing: (code: string) => ['runners', 'pairing', code] as const,
  preferred: (orgId: string) => ['runners', 'preferred', orgId] as const,
  projects: (orgId: string) => ['runners', 'projects', orgId] as const,
  repos: (orgId: string) => ['runners', 'repos', orgId] as const,
};

export const pairingApi: PairingApi = {
  start: (input) => api.post('/api/runners/pairings', input, pairingStartResponseSchema),
  approve: (input) => api.post('/api/runners/pairings/approve', input, deviceResponseSchema),
  poll: (pairingId, pollToken) => api.post(`/api/runners/pairings/${pairingId}/poll`, { pollToken }, pairingPollResponseSchema),
};

export function usePairing(code: string | null) {
  return useQuery({
    queryKey: runnerKeys.pairing(code ?? ''),
    enabled: Boolean(code),
    retry: false,
    queryFn: async () => (await api.get(`/api/runners/pairings/${code}`, pairingInfoResponseSchema)).pairing,
  });
}

export function useDecidePairing() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { userCode: string; approve: boolean; name?: string; useAsMyDevice?: boolean }) =>
      input.approve
        ? api.post('/api/runners/pairings/approve', { userCode: input.userCode, ...(input.name ? { name: input.name } : {}), useAsMyDevice: input.useAsMyDevice === true }, deviceResponseSchema)
        : api.post('/api/runners/pairings/deny', { userCode: input.userCode }),
    onSuccess: invalidate,
  });
}

export function useProjects() {
  const { org } = useSession();
  return useQuery({ queryKey: runnerKeys.projects(org.id), queryFn: async () => (await api.get('/api/projects', projectsResponseSchema)).projects, staleTime: 60_000 });
}

export function useDeviceRepos(): { repos: ProjectRepo[] | null; isLoading: boolean } {
  const { org } = useSession();
  const qc = useQueryClient();
  const supported = useServerCapability('device-repo-paths') === true;
  useWsEvent('project.repos.updated', () => void qc.invalidateQueries({ queryKey: runnerKeys.repos(org.id) }), supported);
  const query = useQuery({
    queryKey: runnerKeys.repos(org.id),
    queryFn: async () => (await api.get('/api/repos', projectReposResponseSchema)).repos,
    enabled: supported,
    staleTime: 30_000,
  });
  return { repos: supported ? (query.data ?? null) : null, isLoading: supported && query.isLoading };
}

export function useLocalCore() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: runnerKeys.local,
    enabled: platform.core.available,
    queryFn: async () => {
      const info = await platform.core.info();
      const [paired, device] = await Promise.all([platform.core.isPaired(), platform.localDevice()]);
      return { info, paired, device };
    },
    staleTime: 10_000,
  });
  useEffect(() => {
    if (!platform.core.available) return;
    let off: (() => void) | null = null;
    let cancelled = false;
    void platform.core.onState(() => void qc.invalidateQueries({ queryKey: ['runners', 'local'] })).then((u) => (cancelled ? u() : (off = u)));
    return () => {
      cancelled = true;
      off?.();
    };
  }, [qc]);
  return q;
}

export function useLocalRunner(enabled: boolean) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: runnerKeys.localRunner, enabled: platform.core.available && enabled, queryFn: () => platform.core.runnerStatus(), refetchInterval: 15_000 });
  useEffect(() => {
    if (!platform.core.available || !enabled) return;
    let off: (() => void) | null = null;
    let cancelled = false;
    void platform.core
      .onEvent((e) => {
        if (e.type === 'session.created' || e.type === 'session.exited' || e.type === 'server.stopping') void qc.invalidateQueries({ queryKey: runnerKeys.localRunner });
      })
      .then((u) => (cancelled ? u() : (off = u)));
    return () => {
      cancelled = true;
      off?.();
    };
  }, [qc, enabled]);
  return q;
}

export function useLocalClaude() {
  return useQuery({ queryKey: runnerKeys.localClaude, enabled: platform.core.available, queryFn: () => platform.core.claudeStatus(), staleTime: 60_000 });
}

const PROVIDERS_RECHECK_MS = 10_000;

export function useClaudeLogin() {
  const qc = useQueryClient();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const refreshServerView = () => {
    void qc.invalidateQueries({ queryKey: ['runners'], predicate: (q) => q.queryKey[1] !== 'local' });
    void qc.invalidateQueries({ queryKey: ['agents', 'provider-status'] });
  };
  const start = () => {
    if (running) return;
    cancelled.current = false;
    setRunning(true);
    setError(null);
    platform.core
      .claudeLogin()
      .then(
        (status) => {
          qc.setQueryData(runnerKeys.localClaude, status);
          refreshServerView();
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(refreshServerView, PROVIDERS_RECHECK_MS);
        },
        (err: Error) => {
          if (!cancelled.current) setError(err.message);
          void qc.invalidateQueries({ queryKey: runnerKeys.localClaude });
        },
      )
      .finally(() => setRunning(false));
  };
  const cancel = () => {
    cancelled.current = true;
    void platform.core.cancelClaudeLogin().catch(() => undefined);
  };
  return { running, error, start, cancel };
}

export function useDevices() {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: runnerKeys.devices(org.id) }));
  return useQuery({ queryKey: runnerKeys.devices(org.id), queryFn: async () => (await api.get('/api/runners/devices', devicesResponseSchema)).devices, staleTime: 15_000 });
}

export function useMembers() {
  const { org } = useSession();
  return useQuery({ queryKey: ['core', 'members', org.id], queryFn: () => api.get(`/api/orgs/${org.id}/members`, orgMembersResponseSchema), staleTime: 60_000 });
}

function useInvalidate() {
  const { org } = useSession();
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: runnerKeys.devices(org.id) });
}

export function useRegisterDevice() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: { name: string; os: string }) => api.post('/api/runners/devices', input, registerDeviceResponseSchema), onSuccess: invalidate });
}

export function useRenameDevice() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: { id: string; name: string }) => api.patch(`/api/runners/devices/${input.id}`, { name: input.name }, deviceResponseSchema), onSuccess: invalidate });
}

export function useSetMyDevice() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; myDevice: boolean }) => api.patch(`/api/runners/devices/${input.id}`, { myDevice: input.myDevice }, deviceResponseSchema),
    onSuccess: invalidate,
  });
}

export function useSetHerdr() {
  const invalidate = useInvalidate();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; herdr: DeviceHerdrSettings }) => api.patch(`/api/runners/devices/${input.id}`, { herdr: input.herdr }, deviceResponseSchema),
    onSuccess: () => {
      invalidate();
      void qc.invalidateQueries({ queryKey: ['runners', 'local-sessions'] });
    },
  });
}

export function useSetOrcaIntegration() {
  const invalidate = useInvalidate();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; export: boolean; import: boolean }) =>
      api.patch(`/api/runners/devices/${input.id}`, { integrations: { orca: { export: input.export, import: input.import } } }, deviceResponseSchema),
    onSuccess: () => {
      invalidate();
      void qc.invalidateQueries({ queryKey: ['runners', 'local-sessions'] });
    },
  });
}

export function useSetRex() {
  const invalidate = useInvalidate();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; rex: DeviceWorkspaceSettings }) => api.patch(`/api/runners/devices/${input.id}`, { integrations: { rex: input.rex } }, deviceResponseSchema),
    onSuccess: () => {
      invalidate();
      void qc.invalidateQueries({ queryKey: ['runners', 'local-sessions'] });
    },
  });
}

export function useSetDeviceSandbox() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; sandbox: DeviceSandboxSettings }) => api.patch(`/api/runners/devices/${input.id}`, { sandbox: input.sandbox }, deviceResponseSchema),
    onSuccess: () => invalidate(),
  });
}

export function usePreferredDevice() {
  const { org } = useSession();
  return useQuery({ queryKey: runnerKeys.preferred(org.id), queryFn: async () => (await api.get('/api/runners/preferred-device', preferredDeviceResponseSchema)).deviceId, staleTime: 30_000 });
}

export function useSetPreferredDevice() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (deviceId: Id | null) => api.put('/api/runners/preferred-device', { deviceId }, preferredDeviceResponseSchema),
    onSuccess: (res) => qc.setQueryData(runnerKeys.preferred(org.id), res.deviceId),
  });
}

export function useRevokeDevice() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => api.delete(`/api/runners/devices/${id}`), onSuccess: invalidate });
}

export function detectOs(ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''): string {
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad/i.test(ua)) return 'iOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return '';
}

export function useClaudeSessions(deviceId: Id | null) {
  return useQuery({
    queryKey: ['runners', 'claude-sessions', deviceId] as const,
    enabled: Boolean(deviceId),
    queryFn: () => api.get(`/api/runners/devices/${deviceId}/claude-sessions`, claudeCliSessionsResponseSchema),
    staleTime: 30_000,
    retry: false,
  });
}

export function useImportClaudeSession() {
  return useMutation({
    mutationFn: (input: { deviceId: Id; sessionId: string; agentId: Id }) =>
      api.post(`/api/runners/devices/${input.deviceId}/claude-sessions/${input.sessionId}/import`, { agentId: input.agentId }, importClaudeSessionResponseSchema),
  });
}

export function useImportAgents() {
  const { org } = useSession();
  return useQuery({
    queryKey: ['runners', 'import-agents', org.id] as const,
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents.filter((a) => a.provider === 'claude'),
    staleTime: 60_000,
  });
}
