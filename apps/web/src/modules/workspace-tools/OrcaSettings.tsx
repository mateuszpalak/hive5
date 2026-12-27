import type { Device } from '@hive/contracts';
import { toast } from '@/ui';
import { useSetTool } from './api';
import { orcaMessages } from './orca.messages';
import { errorMessage } from '@hive/contracts';
import { ToolSwitch } from './ToolSwitch';

const { t } = orcaMessages;

export function OrcaToggle({ device }: { device: Device }) {
  const save = useSetTool('orca');
  const current = { export: device.integrations?.orca?.export ?? false, import: device.integrations?.orca?.import ?? false };
  const update = (next: { export: boolean; import: boolean }, on: boolean) =>
    save.mutate(
      { id: device.id, settings: next },
      {
        onSuccess: () => toast.success(on ? t('settings.saved') : t('settings.off')),
        onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }),
      },
    );
  return (
    <div className="mt-2 space-y-1.5 text-xs" aria-label={t('settings.label')}>
      <ToolSwitch checked={current.export} disabled={save.isPending} onChange={(on) => update({ ...current, export: on }, on)} label={t('settings.export')} hint={t('settings.exportHint')} />
      <ToolSwitch checked={current.import} disabled={save.isPending} onChange={(on) => update({ ...current, import: on }, on)} label={t('settings.import')} hint={t('settings.importHint')} />
    </div>
  );
}
