import { useQuery } from '@tanstack/react-query';
import {
  tailscaleStatusSchema,
  tailscaleDevicesResponseSchema,
  runnerInstallCommandResponseSchema,
  runnerPairingTokensResponseSchema,
  type RunnerInstallCommandBody,
  type RunnerInstallCommandResponse,
  type TailscaleStatus,
} from '@hive/contracts';
import { api, platform, useModuleEnabled, useServerCapability, useSession } from '@/shell';

const TAILSCALE_MODULE = 'tailscale';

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

export function useTailscaleOn(): boolean {
  return useModuleEnabled(TAILSCALE_MODULE);
}

export function useTailscaleStatus(): TailscaleStatus | undefined {
  const { org, hasRole } = useSession();
  const on = useTailscaleOn();
  const supported = useServerCapability('tailscale') !== false;
  const enabled = on && supported && hasRole('admin');
  const query = useQuery({ queryKey: vpsKeys.tailscale(org.id), queryFn: () => api.get('/api/runners/tailscale', tailscaleStatusSchema), enabled, staleTime: 30_000, retry: false });
  return enabled ? query.data : undefined;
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
  const on = useTailscaleOn();
  const enabled = on && platform.vps.available;
  const query = useQuery({ queryKey: vpsKeys.localTailscale, queryFn: () => platform.vps.tailscaleStatus(), enabled, staleTime: 30_000, retry: false });
  return enabled ? query.data : undefined;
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
