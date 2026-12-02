import type { Device } from '@hive/contracts';
import { useServerCapability } from '@/shell';
import { Switch, toast } from '@/ui';
import { useSetOrcaImport } from './api';
import { orcaMessages } from './orca.messages';

const { t } = orcaMessages;

/**
 * PLQ-544 (D54): Orca on a device, opt-in, owner only. Only "Show sessions from Orca" for now; the
 * other direction (Hive5 sessions in Orca) comes with PLQ-545. Stored on the server, which tells
 * the device; a server without the `orca-import` capability cannot store it.
 */
export function OrcaToggle({ device }: { device: Device }) {
  const setImport = useSetOrcaImport();
  const serverSupports = useServerCapability('orca-import') === true;
  const on = device.integrations?.orca?.import ?? false;
  const save = (next: boolean) =>
    setImport.mutate(
      { id: device.id, import: next },
      {
        onSuccess: () => toast.success(next ? t('settings.saved') : t('settings.off')),
        onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }),
      },
    );
  return (
    <div className="mt-2 space-y-1.5 text-xs" aria-label={t('settings.label')}>
      <label className="flex items-center gap-2">
        <Switch checked={on} disabled={setImport.isPending || !serverSupports} onChange={save} label={t('settings.import')} />
        <span>
          {t('settings.import')}
          <span className="block text-muted">{t('settings.importHint')}</span>
        </span>
      </label>
      {!serverSupports && (
        <p className="text-warning" role="note">
          {t('settings.serverOld')}
        </p>
      )}
    </div>
  );
}
