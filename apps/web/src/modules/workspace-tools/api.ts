import { useMutation, useQueryClient } from '@tanstack/react-query';
import { deviceResponseSchema, type DeviceHerdrSettings, type DeviceIntegrationSettings, type DeviceWorkspaceSettings, type ExternalWorkspaceSource } from '@hive/contracts';
import { api } from '@/shell';

function useSetTools<T>(body: (input: T) => { herdr?: DeviceHerdrSettings; integrations?: DeviceIntegrationSettings }) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: T & { id: string }) => api.patch(`/api/runners/devices/${input.id}`, body(input), deviceResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['runners', 'local-sessions'] }),
  });
}

export const useSetHerdr = () => useSetTools((input: { herdr: DeviceHerdrSettings }) => ({ herdr: input.herdr }));

export const useSetTool = (source: Exclude<ExternalWorkspaceSource, 'herdr'>) => useSetTools((input: { settings: DeviceWorkspaceSettings }) => ({ integrations: { [source]: input.settings } }));
