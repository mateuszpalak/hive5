import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Device, DevicesResponse, OrgMembersResponse, RegisterDeviceResponse } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';

export const runnerKeys = {
  devices: (orgId: string) => ['runners', 'devices', orgId] as const,
};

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

export function useShareDevice() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; userId: string; share: boolean }) =>
      input.share ? api.post<{ device: Device }>(`/api/runners/devices/${input.id}/shares`, { userId: input.userId }) : api.delete(`/api/runners/devices/${input.id}/shares/${input.userId}`),
    onSuccess: invalidate,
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
