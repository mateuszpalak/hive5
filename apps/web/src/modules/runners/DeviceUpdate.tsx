import { Download } from 'lucide-react';
import { errorMessage, type Device } from '@hive/contracts';
import { Badge, Button, CopyField, Spinner, Switch, toast } from '@/ui';
import { useRequestDeviceUpdate, useSetAutomaticUpdates } from './api';
import { deviceUpdateMessages } from './device-update.messages';

const { t } = deviceUpdateMessages;

export const UPGRADE_COMMAND = 'curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --upgrade';

const ERROR_KEYS = {
  download: 'error.download',
  signature: 'error.signature',
  checksum: 'error.checksum',
  version: 'error.version',
  older: 'error.older',
  start: 'error.start',
  no_answer: 'error.no_answer',
} as const;

function reason(error: string | null) {
  return t(error !== null && Object.hasOwn(ERROR_KEYS, error) ? ERROR_KEYS[error as keyof typeof ERROR_KEYS] : 'error.unknown');
}

export function canUpdateNow(device: Device): boolean {
  const u = device.update;
  return Boolean(device.online && u?.supported && u.newVersion && (u.state === 'idle' || u.state === 'failed'));
}

function useUpdateRequest() {
  const request = useRequestDeviceUpdate();
  const send = (id: string, cancel = false) => request.mutate({ id, cancel }, { onError: (err) => toast.error(t('requestFailed'), { description: errorMessage(err) }) });
  return { send, pending: request.isPending };
}

export function UpdateAllButton({ devices }: { devices: Device[] }) {
  const { send, pending } = useUpdateRequest();
  const ready = devices.filter(canUpdateNow);
  if (ready.length < 2) return null;
  return (
    <Button size="sm" variant="secondary" icon={<Download className="size-4" />} loading={pending} onClick={() => ready.forEach((d) => send(d.id))}>
      {t('updateAll', { count: ready.length })}
    </Button>
  );
}

function ManualUpdate({ device }: { device: Device }) {
  if (!/linux/i.test(device.os)) return <p className="text-muted">{t('manual.app')}</p>;
  return (
    <>
      <p className="text-muted">{t('manual.linux')}</p>
      <CopyField text={UPGRADE_COMMAND} testId="device-upgrade-command" />
    </>
  );
}

function UpdateProgress({ device }: { device: Device }) {
  const { send, pending } = useUpdateRequest();
  const u = device.update!;
  if (u.state === 'updating')
    return (
      <p className="flex items-center gap-2 text-ink" role="status">
        <Spinner className="size-3.5" />
        {t('updating')}
      </p>
    );
  if (u.state === 'waiting')
    return (
      <p className="flex flex-wrap items-center gap-2" role="status">
        <Badge>{t('waiting')}</Badge>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => send(device.id, true)}>
          {t('cancel')}
        </Button>
      </p>
    );
  if (!u.newVersion) return null;
  const failed = u.state === 'failed';
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={failed ? 'danger' : 'info'}>{failed ? t('failed') : t('available', { version: u.newVersion })}</Badge>
        {canUpdateNow(device) && (
          <Button size="sm" variant="secondary" loading={pending} aria-label={t('updateNamed', { name: device.name })} onClick={() => send(device.id)}>
            {failed ? t('retry') : t('update')}
          </Button>
        )}
      </div>
      {failed && <p className="text-muted">{reason(u.error)}</p>}
      {!device.online && <p className="text-muted">{t('offline')}</p>}
      {device.online && u.supported === false && <ManualUpdate device={device} />}
    </>
  );
}

export function DeviceUpdateRow({ device }: { device: Device }) {
  const setAutomatic = useSetAutomaticUpdates();
  const u = device.update;
  if (!u || (!u.newVersion && u.state !== 'updating' && u.state !== 'waiting' && !u.supported)) return null;
  return (
    <div className="mt-2 space-y-1.5 text-xs" data-testid="device-update">
      <UpdateProgress device={device} />
      {u.supported && (
        <div className="flex items-center gap-2 text-muted">
          <Switch
            size="sm"
            checked={u.automatic}
            disabled={setAutomatic.isPending}
            label={t('automatic')}
            onChange={(automaticUpdates) => setAutomatic.mutate({ id: device.id, automaticUpdates }, { onError: (err) => toast.error(t('requestFailed'), { description: errorMessage(err) }) })}
          />
          <span aria-hidden>{t('automatic')}</span>
        </div>
      )}
    </div>
  );
}
