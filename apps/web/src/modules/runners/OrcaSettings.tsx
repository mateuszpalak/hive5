import type { Device } from '@hive/contracts';
import { useServerCapability } from '@/shell';
import { Switch, toast } from '@/ui';
import { useSetOrcaIntegration } from './api';
import { orcaMessages } from './orca.messages';

const { t } = orcaMessages;

/**
 * PLQ-544, PLQ-545 (D54): Orca on a device, opt-in, owner only, both switches off by default:
 * "Show sessions in Orca" (export: Hive5 sessions as Orca terminals) and "Show sessions from Orca"
 * (import). Stored on the server, which tells the device; a server without the `orca-import`
 * capability cannot store either, one without `orca-export` cannot store the export.
 */
export function OrcaToggle({ device }: { device: Device }) {
  const save = useSetOrcaIntegration();
  const serverSupports = useServerCapability('orca-import') === true;
  const serverExports = useServerCapability('orca-export') === true;
  const current = { export: device.integrations?.orca?.export ?? false, import: device.integrations?.orca?.import ?? false };
  const update = (next: { export: boolean; import: boolean }, on: boolean) =>
    save.mutate(
      { id: device.id, ...next },
      {
        onSuccess: () => toast.success(on ? t('settings.saved') : t('settings.off')),
        onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }),
      },
    );
  return (
    <div className="mt-2 space-y-1.5 text-xs" aria-label={t('settings.label')}>
      <label className="flex items-center gap-2">
        <Switch checked={current.export} disabled={save.isPending || !serverSupports || !serverExports} onChange={(on) => update({ ...current, export: on }, on)} label={t('settings.export')} />
        <span>
          {t('settings.export')}
          <span className="block text-muted">{t('settings.exportHint')}</span>
        </span>
      </label>
      <label className="flex items-center gap-2">
        <Switch checked={current.import} disabled={save.isPending || !serverSupports} onChange={(on) => update({ ...current, import: on }, on)} label={t('settings.import')} />
        <span>
          {t('settings.import')}
          <span className="block text-muted">{t('settings.importHint')}</span>
        </span>
      </label>
      {!serverSupports ? (
        <p className="text-warning" role="note">
          {t('settings.serverOld')}
        </p>
      ) : (
        !serverExports && (
          <p className="text-muted" role="note">
            {t('settings.exportServerOld')}
          </p>
        )
      )}
    </div>
  );
}
