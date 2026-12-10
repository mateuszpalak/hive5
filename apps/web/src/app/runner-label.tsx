import { Link } from '@tanstack/react-router';
import type { Device } from '@hive/contracts';
import { shellMessages } from './messages';

export function runnerLabel(target: string | null | undefined, devices: Device[] = []): string {
  const { t } = shellMessages;
  if (!target || target === 'my-device') return t('runner.default');
  if (target === 'server') return t('runner.server');
  const id = target.startsWith('device:') ? target.slice('device:'.length) : target;
  return t('runner.device', { name: devices.find((d) => d.id === id)?.name ?? t('runner.unknownName') });
}

const DEVICES_SETTINGS = { to: '/settings', search: { tab: 'devices' } as never } as const;

export function RunnerSettingsLink({ className }: { className?: string }) {
  return (
    <Link {...DEVICES_SETTINGS} className={className ?? 'font-medium text-link hover:text-link-hover hover:underline'}>
      {shellMessages.t('runner.settingsLink')}
    </Link>
  );
}
