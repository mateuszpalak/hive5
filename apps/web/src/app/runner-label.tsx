import { Link } from '@tanstack/react-router';
import type { Device } from '@hive/contracts';
import { shellMessages } from './messages';

/**
 * How a run's runner reads (`my-device` / `server` / `device:<id>`). Pure: the devices come from
 * the caller (`useRunnerDeviceList()` from '@/shell'). The device choices themselves belong to the
 * runners module (PLQ-635).
 */
export function runnerLabel(target: string | null | undefined, devices: Device[] = []): string {
  const { t } = shellMessages;
  if (!target || target === 'my-device') return t('runner.default');
  if (target === 'server') return t('runner.server');
  const id = target.startsWith('device:') ? target.slice('device:'.length) : target;
  return t('runner.device', { name: devices.find((d) => d.id === id)?.name ?? t('runner.unknownName') });
}

/** Settings → Devices, where the preferred device (the only default, D65) is set. */
const DEVICES_SETTINGS = { to: '/settings', search: { tab: 'devices' } as never } as const;

/**
 * D65: the one link from every per-start device choice to the only default ("Preferred" in
 * Settings → Devices).
 */
export function RunnerSettingsLink({ className }: { className?: string }) {
  return (
    <Link {...DEVICES_SETTINGS} className={className ?? 'font-medium text-link hover:text-link-hover hover:underline'}>
      {shellMessages.t('runner.settingsLink')}
    </Link>
  );
}
