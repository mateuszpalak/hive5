import { Ellipsis, Star, StarOff, Trash2, UserCheck, UserX } from 'lucide-react';
import type { Device, ProviderDeviceLogin } from '@hive/contracts';
import { formatDateParts, ModuleSlot, useSession } from '@/shell';
import { Badge, Button, cn, Menu, StatusDot, toast, type MenuItem } from '@/ui';
import { usePreferredDevice, useSetMyDevice, useSetPreferredDevice } from './api';
import { DeviceSandboxSummary } from './SandboxSettings';
import { DeviceLoginRow } from './ProviderLogin';
import { DeviceMaxRuns } from './MaxRuns';
import { DeviceUpdateRow } from './DeviceUpdate';
import { runnersMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t } = runnersMessages;

const ago = (iso: string | null) => (iso ? formatDateParts(iso, { dateStyle: 'short', timeStyle: 'short' }) : t('never'));

const COLUMN = { status: 'w-24 shrink-0', version: 'hidden w-20 shrink-0 sm:block', menu: 'w-7 shrink-0' } as const;

export function DeviceColumns() {
  return (
    <div aria-hidden className="hidden h-8 items-center gap-4 px-4 text-xs font-medium text-subtle sm:flex">
      <span className="min-w-0 flex-1">{t('devices.colName')}</span>
      <span className={COLUMN.status}>{t('devices.colStatus')}</span>
      <span className={COLUMN.version}>{t('devices.colVersion')}</span>
      <span className={COLUMN.menu} />
    </div>
  );
}

export function DeviceRow({ device: d, here, login, onRemove }: { device: Device; here: boolean; login: ProviderDeviceLogin | undefined; onRemove: () => void }) {
  const { user } = useSession();
  const mine = d.ownerId === user.id;
  const preferred = usePreferredDevice();
  const setMyDevice = useSetMyDevice();
  const setPreferred = useSetPreferredDevice();
  const isPreferred = mine && preferred.data === d.id;
  const failed = (err: unknown) => toast.error(t('saveFailed'), { description: errorMessage(err) });
  const items: MenuItem[] = [
    ...(mine
      ? [
          {
            label: d.myDevice === false ? t('devices.useAsMine') : t('devices.dontUseAsMine'),
            icon: d.myDevice === false ? <UserCheck /> : <UserX />,
            disabled: setMyDevice.isPending,
            onSelect: () => setMyDevice.mutate({ id: d.id, myDevice: d.myDevice === false }, { onError: failed }),
          },
        ]
      : []),
    ...(mine && d.myDevice !== false
      ? [
          {
            label: isPreferred ? t('devices.unsetPreferred') : t('devices.setPreferred'),
            icon: isPreferred ? <StarOff /> : <Star />,
            disabled: setPreferred.isPending,
            onSelect: () => setPreferred.mutate(isPreferred ? null : d.id, { onError: failed }),
          },
        ]
      : []),
    ...(mine ? [{ type: 'separator' as const }] : []),
    { label: t('devices.remove'), icon: <Trash2 />, danger: true, onSelect: onRemove },
  ];
  const kind = [d.os || null, here ? t('devices.thisDevice') : null].filter(Boolean).join(' · ');
  return (
    <li data-device-row={d.id} className="px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 basis-40">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-medium text-ink">{d.name}</span>
            {kind && <span className="text-xs text-subtle">{kind}</span>}
            {isPreferred && (
              <Badge tone="accent">
                <Star aria-hidden />
                {t('devices.preferred')}
              </Badge>
            )}
            {!mine && <Badge>{d.ownerName ? t('devices.ownedBy', { name: d.ownerName }) : t('devices.otherPerson')}</Badge>}
            {mine && d.myDevice === false && <Badge tone="warning">{t('devices.notMyDevice')}</Badge>}
          </p>
          <p className="truncate text-xs text-muted">{t('devices.lastOnline', { when: ago(d.lastSeenAt) })}</p>
        </div>
        <span className={cn('flex items-center gap-1.5 text-xs', COLUMN.status, d.online ? 'text-ink' : 'text-muted')}>
          <StatusDot status={d.online ? 'online' : 'offline'} />
          {d.online ? t('devices.online') : t('devices.offline')}
        </span>
        <span className={cn('truncate font-mono text-xs text-muted', COLUMN.version)}>{d.runnerVersion ?? '-'}</span>
        <Menu
          align="end"
          items={items}
          trigger={(p) => (
            <Button {...p} size="icon-sm" variant="ghost" aria-label={t('devices.more', { name: d.name })} title={t('devices.more', { name: d.name })} className={COLUMN.menu}>
              <Ellipsis className="size-4" />
            </Button>
          )}
        />
      </div>
      <div className="empty:hidden">
        {mine && !here && <DeviceUpdateRow device={d} />}
        <DeviceSandboxSummary device={d} mine={mine} />
        {!here && <DeviceMaxRuns device={d} mine={mine} />}
        {mine && !here && <DeviceLoginRow device={d} login={login} />}
        {mine && <ModuleSlot name="devices.device.tools" props={{ device: d, here }} />}
      </div>
    </li>
  );
}
