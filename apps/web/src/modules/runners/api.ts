import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  agentsResponseSchema,
  claudeCliSessionsResponseSchema,
  importClaudeSessionResponseSchema,
  type Device,
  type DeviceHerdrSettings,
  type DeviceSandboxSettings,
  type DevicesResponse,
  type DeviceWorkspaceSettings,
  type Id,
  type OrgMembersResponse,
  type PairingPollResponse,
  type PairingStartResponse,
  type PreferredDeviceResponse,
  type ProjectRepo,
  type ProjectReposResponse,
  type ProjectsResponse,
  type RegisterDeviceResponse,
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

/** pairing endpoints (POST /api/runners/pairings …) */
export const pairingApi: PairingApi = {
  start: (input) => api.post<PairingStartResponse>('/api/runners/pairings', input),
  approve: (input) => api.post<{ device: Device }>('/api/runners/pairings/approve', input),
  poll: (pairingId, pollToken) => api.post<PairingPollResponse>(`/api/runners/pairings/${pairingId}/poll`, { pollToken }),
};

export interface PairingInfo {
  id: Id;
  userCode: string;
  name: string;
  os: string;
  runnerVersion: string | null;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'delivered';
  expiresAt: string;
  createdAt?: string;
  /** where the pairing request came from (shown with the new-device warning) */
  requesterIp?: string | null;
  requesterAgent?: string | null;
  deviceId: Id | null;
}

/** what a user code would pair (confirmation of a headless runner) */
export function usePairing(code: string | null) {
  return useQuery({
    queryKey: runnerKeys.pairing(code ?? ''),
    enabled: Boolean(code),
    retry: false,
    queryFn: async () => (await api.get<{ pairing: PairingInfo }>(`/api/runners/pairings/${code}`)).pairing,
  });
}

export function useDecidePairing() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { userCode: string; approve: boolean; name?: string; useAsMyDevice?: boolean }) =>
      input.approve
        ? api.post<{ device: Device }>('/api/runners/pairings/approve', { userCode: input.userCode, ...(input.name ? { name: input.name } : {}), useAsMyDevice: input.useAsMyDevice === true })
        : api.post('/api/runners/pairings/deny', { userCode: input.userCode }),
    onSuccess: invalidate,
  });
}

export function useProjects() {
  const { org } = useSession();
  return useQuery({ queryKey: runnerKeys.projects(org.id), queryFn: async () => (await api.get<ProjectsResponse>('/api/projects')).projects, staleTime: 60_000 });
}

/**
 * PLQ-455 (D36): every repository of the org's projects for per-repository device paths. null
 * while loading or against a server without `device-repo-paths` (the device then keeps one path
 * per project). Refreshed on `project.repos.updated`.
 */
export function useDeviceRepos(): { repos: ProjectRepo[] | null; isLoading: boolean } {
  const { org } = useSession();
  const qc = useQueryClient();
  const supported = useServerCapability('device-repo-paths') === true;
  useWsEvent('project.repos.updated', () => void qc.invalidateQueries({ queryKey: runnerKeys.repos(org.id) }), supported);
  const query = useQuery({
    queryKey: runnerKeys.repos(org.id),
    queryFn: async () => (await api.get<ProjectReposResponse>('/api/repos')).repos,
    enabled: supported,
    staleTime: 30_000,
  });
  return { repos: supported ? (query.data ?? null) : null, isLoading: supported && query.isLoading };
}

// ---- this desktop (platform.core) ----------------------------------------------------------------

/** daemon info (installed / connected / version / settings); refreshed on connection changes */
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
    // runner state changes are not journal events; session changes are a good moment to refresh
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

/** how long after a login the server's view of this device's login is read again (the device reports it within seconds) */
const PROVIDERS_RECHECK_MS = 10_000;

/**
 * "Log in to Claude" on this computer (PLQ-587, desktop only): `claude auth login` runs in the
 * desktop app (`platform.core.claudeLogin`) and opens the system browser. When it is done the local
 * status is replaced and the server's view of the device login (`device.providers`, reported by
 * Hive5 Core) is read again.
 */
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
    // what the server knows: devices and host logins (runners module; this computer's own
    // queries under ['runners', 'local'] are fresh already) and the provider account status
    // (Settings → AI accounts)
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
  // online/offline, shares and renames arrive live
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: runnerKeys.devices(org.id) }));
  return useQuery({ queryKey: runnerKeys.devices(org.id), queryFn: async () => (await api.get<DevicesResponse>('/api/runners/devices')).devices, staleTime: 15_000 });
}

export function useMembers() {
  const { org } = useSession();
  return useQuery({ queryKey: ['core', 'members', org.id], queryFn: () => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`), staleTime: 60_000 });
}

function useInvalidate() {
  const { org } = useSession();
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: runnerKeys.devices(org.id) });
}

export function useRegisterDevice() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: { name: string; os: string }) => api.post<RegisterDeviceResponse>('/api/runners/devices', input), onSuccess: invalidate });
}

export function useRenameDevice() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (input: { id: string; name: string }) => api.patch<{ device: Device }>(`/api/runners/devices/${input.id}`, { name: input.name }), onSuccess: invalidate });
}

/** may `my-device` runs go to this device (owner's confirmation) */
export function useSetMyDevice() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; myDevice: boolean }) => api.patch<{ device: Device }>(`/api/runners/devices/${input.id}`, { myDevice: input.myDevice }),
    onSuccess: invalidate,
  });
}

/** herdr opt-in of a device (owner): show its Hive5 sessions in herdr / herdr sessions in Hive5 */
export function useSetHerdr() {
  const invalidate = useInvalidate();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; herdr: DeviceHerdrSettings }) => api.patch<{ device: Device }>(`/api/runners/devices/${input.id}`, { herdr: input.herdr }),
    onSuccess: () => {
      invalidate();
      void qc.invalidateQueries({ queryKey: ['runners', 'local-sessions'] });
    },
  });
}

/** PLQ-544, PLQ-545: "Show sessions from Orca" (import) and "Show sessions in Orca" (export) */
export function useSetOrcaIntegration() {
  const invalidate = useInvalidate();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; export: boolean; import: boolean }) =>
      api.patch<{ device: Device }>(`/api/runners/devices/${input.id}`, { integrations: { orca: { export: input.export, import: input.import } } }),
    onSuccess: () => {
      invalidate();
      void qc.invalidateQueries({ queryKey: ['runners', 'local-sessions'] });
    },
  });
}

/** PLQ-547: the Rex opt-in of a device (owner): Hive5 sessions in Rex / Rex sessions in Hive5 */
export function useSetRex() {
  const invalidate = useInvalidate();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; rex: DeviceWorkspaceSettings }) => api.patch<{ device: Device }>(`/api/runners/devices/${input.id}`, { integrations: { rex: input.rex } }),
    onSuccess: () => {
      invalidate();
      void qc.invalidateQueries({ queryKey: ['runners', 'local-sessions'] });
    },
  });
}

/** PLQ-554 (D53): the owner's sandbox switch and extra paths of a device */
export function useSetDeviceSandbox() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; sandbox: DeviceSandboxSettings }) => api.patch<{ device: Device }>(`/api/runners/devices/${input.id}`, { sandbox: input.sandbox }),
    onSuccess: () => invalidate(),
  });
}

/** D60 (PLQ-573, d1): the person's preferred device (runs without a device choice go there first) */
export function usePreferredDevice() {
  const { org } = useSession();
  return useQuery({ queryKey: runnerKeys.preferred(org.id), queryFn: async () => (await api.get<PreferredDeviceResponse>('/api/runners/preferred-device')).deviceId, staleTime: 30_000 });
}

export function useSetPreferredDevice() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (deviceId: Id | null) => api.put<PreferredDeviceResponse>('/api/runners/preferred-device', { deviceId }),
    onSuccess: (res) => qc.setQueryData(runnerKeys.preferred(org.id), res.deviceId),
  });
}

export function useRevokeDevice() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => api.delete(`/api/runners/devices/${id}`), onSuccess: invalidate });
}

/** Guess the OS of this computer (prefills the register form). */
export function detectOs(ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''): string {
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad/i.test(ua)) return 'iOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return '';
}

// ---- PLQ-436: Claude Code CLI conversations on the person's device -----------------------------

/** the device's Claude Code conversations, read on the device only while the import page asks */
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

/** agents a conversation can continue with (`GET /api/agents`): only Claude agents can resume a Claude Code session */
export function useImportAgents() {
  const { org } = useSession();
  return useQuery({
    queryKey: ['runners', 'import-agents', org.id] as const,
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents.filter((a) => a.provider === 'claude'),
    staleTime: 60_000,
  });
}
