import { useQuery } from '@tanstack/react-query';
import type { Device, DevicesResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { Select } from '@/ui';
import { useSession } from './session';
import { shellMessages } from './messages';

/** same key as the runners module (shared cache of GET /api/runners/devices) */
const devicesKey = (orgId: string) => ['runners', 'devices', orgId] as const;

export function useRunnerDeviceList() {
  const { org } = useSession();
  return useQuery({
    queryKey: devicesKey(org.id),
    queryFn: async (): Promise<Device[]> => {
      try {
        return (await api.get<DevicesResponse>('/api/runners/devices')).devices;
      } catch {
        return []; // runners module not installed
      }
    },
    staleTime: 30_000,
  });
}

export function runnerLabel(target: string | null | undefined, devices: Device[] = []): string {
  const { t } = shellMessages;
  if (!target) return t('runner.default');
  if (target === 'server') return t('runner.server');
  if (target === 'my-device') return t('runner.myDevice');
  const id = target.startsWith('device:') ? target.slice('device:'.length) : target;
  return t('runner.device', { name: devices.find((d) => d.id === id)?.name ?? t('runner.unknownName') });
}

/**
 * Where an agent run executes (PLAN §4a): server | my-device | device:<id>. With `defaultLabel`
 * the empty value means "the agent's / step's default".
 */
export function RunnerSelect({
  value,
  onChange,
  defaultLabel,
  id,
  className,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  autoFocus,
}: {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  /** offer an empty option (e.g. "The agent's default runner") */
  defaultLabel?: string;
  id?: string;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  autoFocus?: boolean;
}) {
  const devices = useRunnerDeviceList();
  const list = devices.data ?? [];
  const v = value ?? '';
  const unknown = v.startsWith('device:') && !list.some((d) => `device:${d.id}` === v);
  return (
    <Select
      id={id}
      className={className}
      // a <Field> label names it; the fallback is for bare selects
      aria-label={id ? ariaLabel : (ariaLabel ?? shellMessages.t('runner.where'))}
      aria-describedby={describedBy}
      autoFocus={autoFocus}
      value={v}
      onChange={(e) => onChange(e.target.value || null)}
    >
      {defaultLabel !== undefined && <option value="">{defaultLabel}</option>}
      <option value="server">{shellMessages.t('runner.server')}</option>
      <option value="my-device">{shellMessages.t('runner.myDeviceAny')}</option>
      {list.map((d) => (
        <option key={d.id} value={`device:${d.id}`}>
          {d.name}
          {d.online ? ' · online' : ' · offline'}
          {d.ownerName ? ` · ${d.ownerName}` : ''}
        </option>
      ))}
      {unknown && <option value={v}>{shellMessages.t('runner.unknownDevice')}</option>}
    </Select>
  );
}
