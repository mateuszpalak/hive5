import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { tailscaleStatusSchema, TAILSCALE_APP_SLUG, type TailscaleConnectBody, type TailscaleStatus } from '@hive/contracts';
import { api, useServerCapability, useSession, useWsEvent } from '@/shell';

const PATH = '/api/runners/tailscale';
const statusKey = (orgId: string) => ['tailscale', orgId] as const;

export function useTailscaleIntegration() {
  const { org, hasRole } = useSession();
  const qc = useQueryClient();
  const supported = useServerCapability('tailscale') !== false;
  const refresh = (slug: string, kind: string) => {
    if (kind === 'app' && slug === TAILSCALE_APP_SLUG) void qc.invalidateQueries({ queryKey: statusKey(org.id) });
  };
  useWsEvent('marketplace.installed', ({ installation }) => refresh(installation.slug, installation.kind));
  useWsEvent('marketplace.settings.updated', ({ installation }) => refresh(installation.slug, installation.kind));
  useWsEvent('marketplace.uninstalled', ({ slug, kind }) => refresh(slug, kind));
  return useQuery({ queryKey: statusKey(org.id), queryFn: () => api.get(PATH, tailscaleStatusSchema), enabled: supported && hasRole('admin'), staleTime: 30_000, retry: false });
}

export function useConnectTailscale() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TailscaleConnectBody) => api.put(PATH, body, tailscaleStatusSchema),
    onSuccess: (status) => qc.setQueryData(statusKey(org.id), status),
  });
}

export function useDisconnectTailscale() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete(PATH),
    onSuccess: () => qc.setQueryData<TailscaleStatus>(statusKey(org.id), { connected: false, installed: true }),
  });
}
