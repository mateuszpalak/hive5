import { useState } from 'react';
import type { Device } from '@hive/contracts';
import { Field, Select, toast } from '@/ui';
import { useSetDeviceMaxRuns } from './api';
import { runnersMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t } = runnersMessages;

export const DEFAULT_MAX_RUNS = 2;

export function maxRunsChoices(current: number): number[] {
  const base = Array.from({ length: 10 }, (_, i) => i + 1);
  return base.includes(current) ? base : [...base, current].sort((a, b) => a - b);
}

interface MaxRunsSettingProps {
  label: string;
  current: number | null;
  save: ((n: number) => Promise<unknown>) | null;
  saved: (n: number) => string;
  note?: string | undefined;
}

export function MaxRunsSetting({ label, current, save, saved, note }: MaxRunsSettingProps) {
  const [saving, setSaving] = useState(false);
  const change = async (n: number) => {
    if (!save) return;
    setSaving(true);
    try {
      await save(n);
      toast.success(saved(n));
    } catch (err) {
      toast.error(t('saveFailed'), { description: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };
  const help = note ? `${t('this.maxRunsHint')} ${note}` : t('this.maxRunsHint');
  return (
    <Field label={label} help={help}>
      {(p) =>
        current === null ? (
          <p {...p} className="text-sm text-muted">
            {t('devices.maxRunsUnknown')}
          </p>
        ) : (
          <Select {...p} value={String(current)} disabled={!save || saving} onChange={(e) => void change(Number(e.target.value))} className="w-full sm:w-60">
            {maxRunsChoices(current).map((n) => (
              <option key={n} value={n}>
                {n === DEFAULT_MAX_RUNS ? t('this.maxRunsDefault', { count: n }) : t('this.maxRunsOption', { count: n })}
              </option>
            ))}
          </Select>
        )
      }
    </Field>
  );
}

function remoteNote(device: Device, mine: boolean): string | undefined {
  if (!mine) return t('devices.maxRunsOwner');
  if (!device.online) return t('devices.maxRunsOffline');
  return device.maxRunsSettable ? undefined : t('devices.maxRunsOutdated');
}

export function DeviceMaxRuns({ device, mine }: { device: Device; mine: boolean }) {
  const setMaxRuns = useSetDeviceMaxRuns();
  const note = remoteNote(device, mine);
  return (
    <div className="mt-2">
      <MaxRunsSetting
        label={t('devices.maxRuns')}
        current={device.maxConcurrentRuns ?? null}
        save={note ? null : (n) => setMaxRuns.mutateAsync({ id: device.id, maxConcurrentRuns: n })}
        saved={(n) => t('devices.maxRunsSaved', { name: device.name, count: n })}
        note={note}
      />
    </div>
  );
}
