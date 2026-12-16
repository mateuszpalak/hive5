import type { Device, DeviceWorkspaceSettings } from '@hive/contracts';
import { useServerCapability } from '@/shell';
import { Switch, toast } from '@/ui';
import { useSetRex } from './api';
import { rexMessages } from './rex.messages';
import { errorMessage } from '@hive/contracts';

const { t } = rexMessages;

const OFF: DeviceWorkspaceSettings = { export: false, import: false };

export function RexToggles({ device }: { device: Device }) {
  const setRex = useSetRex();
  const serverSupports = useServerCapability('rex') === true;
  const current = device.integrations?.rex ?? OFF;
  const save = (next: DeviceWorkspaceSettings) =>
    setRex.mutate(
      { id: device.id, rex: next },
      {
        onSuccess: () => toast.success(next.export || next.import ? t('settings.saved') : t('settings.off')),
        onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }),
      },
    );
  const disabled = setRex.isPending || !serverSupports;
  return (
    <div className="mt-2 space-y-1.5 text-xs" aria-label={t('settings.label')}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex items-center gap-2">
          <Switch checked={current.export} disabled={disabled} onChange={(v) => save({ ...current, export: v })} label={t('settings.export')} />
          <span>
            {t('settings.export')}
            <span className="block text-muted">{t('settings.exportHint')}</span>
          </span>
        </label>
        <label className="flex items-center gap-2">
          <Switch checked={current.import} disabled={disabled} onChange={(v) => save({ ...current, import: v })} label={t('settings.import')} />
          <span>
            {t('settings.import')}
            <span className="block text-muted">{t('settings.importHint')}</span>
          </span>
        </label>
      </div>
      {!serverSupports && (
        <p className="text-warning" role="note">
          {t('settings.serverOld')}
        </p>
      )}
    </div>
  );
}
