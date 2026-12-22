import type { Device, DeviceWorkspaceSettings } from '@hive/contracts';
import { useServerCapability } from '@/shell';
import { toast } from '@/ui';
import { useSetTool } from './api';
import { rexMessages } from './rex.messages';
import { errorMessage } from '@hive/contracts';
import { ToolSwitch } from './ToolSwitch';

const { t } = rexMessages;

const OFF: DeviceWorkspaceSettings = { export: false, import: false };

export function RexToggles({ device }: { device: Device }) {
  const setRex = useSetTool('rex');
  const serverSupports = useServerCapability('rex') === true;
  const current = device.integrations?.rex ?? OFF;
  const save = (next: DeviceWorkspaceSettings) =>
    setRex.mutate(
      { id: device.id, settings: next },
      {
        onSuccess: () => toast.success(next.export || next.import ? t('settings.saved') : t('settings.off')),
        onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }),
      },
    );
  const disabled = setRex.isPending || !serverSupports;
  return (
    <div className="mt-2 space-y-1.5 text-xs" aria-label={t('settings.label')}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <ToolSwitch checked={current.export} disabled={disabled} onChange={(v) => save({ ...current, export: v })} label={t('settings.export')} hint={t('settings.exportHint')} />
        <ToolSwitch checked={current.import} disabled={disabled} onChange={(v) => save({ ...current, import: v })} label={t('settings.import')} hint={t('settings.importHint')} />
      </div>
      {!serverSupports && (
        <p className="text-warning" role="note">
          {t('settings.serverOld')}
        </p>
      )}
    </div>
  );
}
