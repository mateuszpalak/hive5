import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  TAILSCALE_APP_SLUG,
  type RunnerInstallCommandBody,
  type RunnerInstallCommandResponse,
  type RunnerPairingTokensResponse,
  type TailscaleConnectBody,
  type TailscaleDevicesResponse,
  type TailscaleStatus,
} from '@hive/contracts';
import { api, platform, useServerCapability, useSession, useWsEvent } from '@/shell';

/**
 * PLQ-534: the server side of "Add server (VPS)" (PLQ-532, D51): the org's Tailscale integration
 * and the one-time install command. All of it is org admin only; members never call it.
 */
export const vpsKeys = {
  tailscale: (orgId: string) => ['runners', 'tailscale', orgId] as const,
  tailscaleDevices: (orgId: string) => ['runners', 'tailscale', orgId, 'devices'] as const,
  localTailscale: ['runners', 'local', 'tailscale'] as const,
  pairingTokens: (orgId: string) => ['runners', 'pairing-tokens', orgId] as const,
};

/** the person may add a VPS: an org admin on a server with the install command */
export function useCanAddVps(): { admin: boolean; supported: boolean | null } {
  const { hasRole } = useSession();
  return { admin: hasRole('admin'), supported: useServerCapability('runner-install-command') };
}

/**
 * `GET /api/runners/tailscale` (admin, server with `tailscale`); never carries a secret.
 * PLQ-637: `installed: false` until an admin installs Tailscale from the Marketplace; refreshed
 * when the item is installed, turned on or off or uninstalled.
 */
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
    queryFn: () => api.get<TailscaleStatus>('/api/runners/tailscale'),
    enabled: enabled && supported && hasRole('admin'),
    staleTime: 30_000,
    retry: false,
  });
}

/** the tailnet's machines through the integration (only when it can read devices) */
export function useTailscaleDevices(status: TailscaleStatus | undefined) {
  const { org } = useSession();
  const enabled = status?.connected === true && status.secretReadable && status.capabilities.includes('devices:read');
  return useQuery({
    queryKey: vpsKeys.tailscaleDevices(org.id),
    queryFn: () => api.get<TailscaleDevicesResponse>('/api/runners/tailscale/devices'),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

/** this computer's Tailscale client (desktop only; no Tailscale account in Hive5 needed) */
export function useLocalTailscale() {
  return useQuery({ queryKey: vpsKeys.localTailscale, queryFn: () => platform.vps.tailscaleStatus(), enabled: platform.vps.available, staleTime: 30_000, retry: false });
}

export function useConnectTailscale() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TailscaleConnectBody) => api.put<TailscaleStatus>('/api/runners/tailscale', body),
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

/** `POST /api/runners/install-command`: a one-time token (+ auth key) and the command, shown once */
export function mintInstallCommand(body: RunnerInstallCommandBody): Promise<RunnerInstallCommandResponse> {
  return api.post<RunnerInstallCommandResponse>('/api/runners/install-command', body);
}

/** the org's recent pairing tokens: which device a token created (polled while waiting for the VPS) */
export function usePairingTokens(enabled: boolean) {
  const { org } = useSession();
  return useQuery({
    queryKey: vpsKeys.pairingTokens(org.id),
    queryFn: async () => (await api.get<RunnerPairingTokensResponse>('/api/runners/pairing-tokens')).tokens,
    enabled,
    refetchInterval: enabled ? 5_000 : false,
    retry: false,
  });
}
