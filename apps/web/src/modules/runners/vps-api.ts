import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  tailscaleStatusSchema,
  tailscaleDevicesResponseSchema,
  runnerInstallCommandResponseSchema,
  runnerPairingTokensResponseSchema,
  TAILSCALE_APP_SLUG,
  type RunnerInstallCommandBody,
  type RunnerInstallCommandResponse,
  type TailscaleConnectBody,
  type TailscaleStatus,
} from '@hive/contracts';
import { api, platform, useServerCapability, useSession, useWsEvent } from '@/shell';

export const vpsKeys = {
  tailscale: (orgId: string) => ['runners', 'tailscale', orgId] as const,
  tailscaleDevices: (orgId: string) => ['runners', 'tailscale', orgId, 'devices'] as const,
  localTailscale: ['runners', 'local', 'tailscale'] as const,
  pairingTokens: (orgId: string) => ['runners', 'pairing-tokens', orgId] as const,
};

export function useCanAddVps(): { admin: boolean; supported: boolean | null } {
  const { hasRole } = useSession();
  return { admin: hasRole('admin'), supported: useServerCapability('runner-install-command') };
}

export function useTailscaleIntegration(enabled = true) {
  const { org, hasRole } = useSession();
  const qc = useQueryClient();
  const supported = useServerCapability('tailscale') !== false;
  const refresh = (slug: string, kind: string) => {
    if (kind === 'app' && slug === TAILSCALE_APP_SLUG) void qc.invalidateQueries({ queryKey: vpsKeys.tailscale(org.id) });
  };
  useWsEvent('marketplace.installed', ({ installation }) => refresh(installation.slug, installation.kind));
  useWsEvent('marketplace.settings.updated', ({ installation }) => refresh(installation.slug, installation.kind));
  useWsEvent('marketplace.uninstalled', ({ slug, kind }) => refresh(slug, kind));
  return useQuery({
    queryKey: vpsKeys.tailscale(org.id),
    queryFn: () => api.get('/api/runners/tailscale', tailscaleStatusSchema),
    enabled: enabled && supported && hasRole('admin'),
    staleTime: 30_000,
    retry: false,
  });
}

export function useTailscaleDevices(status: TailscaleStatus | undefined) {
  const { org } = useSession();
  const enabled = status?.connected === true && status.secretReadable && status.capabilities.includes('devices:read');
  return useQuery({
    queryKey: vpsKeys.tailscaleDevices(org.id),
    queryFn: () => api.get('/api/runners/tailscale/devices', tailscaleDevicesResponseSchema),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export function useLocalTailscale() {
  return useQuery({ queryKey: vpsKeys.localTailscale, queryFn: () => platform.vps.tailscaleStatus(), enabled: platform.vps.available, staleTime: 30_000, retry: false });
}

export function useConnectTailscale() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TailscaleConnectBody) => api.put('/api/runners/tailscale', body, tailscaleStatusSchema),
    onSuccess: (status) => {
      qc.setQueryData(vpsKeys.tailscale(org.id), status);
      void qc.invalidateQueries({ queryKey: vpsKeys.tailscaleDevices(org.id) });
    },
  });
}

export function useDisconnectTailscale() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete('/api/runners/tailscale'),
    onSuccess: () => {
      qc.setQueryData<TailscaleStatus>(vpsKeys.tailscale(org.id), { connected: false, installed: true });
      qc.removeQueries({ queryKey: vpsKeys.tailscaleDevices(org.id) });
    },
  });
}

export function mintInstallCommand(body: RunnerInstallCommandBody): Promise<RunnerInstallCommandResponse> {
  return api.post('/api/runners/install-command', body, runnerInstallCommandResponseSchema);
}

export function usePairingTokens(enabled: boolean) {
  const { org } = useSession();
  return useQuery({
    queryKey: vpsKeys.pairingTokens(org.id),
    queryFn: async () => (await api.get('/api/runners/pairing-tokens', runnerPairingTokensResponseSchema)).tokens,
    enabled,
    refetchInterval: enabled ? 5_000 : false,
    retry: false,
  });
}
