import { useId } from 'react';
import { DEFAULT_CHANNEL_TTL_DAYS } from '@hive/contracts';
import { Select, Switch } from '@/ui';
import { afterDaysLabel, daysLabel, TTL_CHOICES } from '../ttl';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

/**
 * "Temporary channel" (PLAN §15.1 p.5): on/off + inactivity TTL in days. `value` null = permanent.
 */
export function TtlField({ value, onChange, disabled }: { value: number | null; onChange: (v: number | null) => void; disabled?: boolean }) {
  const id = useId();
  const on = value !== null;
  const choices: number[] = [...TTL_CHOICES];
  if (value !== null && !choices.includes(value)) choices.push(value);
  choices.sort((a, b) => a - b);
  return (
    <div className="space-y-2 rounded-xl border border-border p-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="block text-sm font-medium">
            {tr('ttl.label')}
          </label>
          <p className="text-xs text-muted">{on ? tr('ttl.on', { after: afterDaysLabel(value) }) : tr('ttl.off')}</p>
        </div>
        <Switch checked={on} disabled={disabled} label={tr('ttl.label')} onChange={(v) => onChange(v ? DEFAULT_CHANNEL_TTL_DAYS : null)} />
      </div>
      {on && (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted">{tr('ttl.archiveAfter')}</span>
          <Select id={id} className="w-32" value={String(value)} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
            {choices.map((d) => (
              <option key={d} value={d}>
                {daysLabel(d)}
              </option>
            ))}
          </Select>
          <span className="text-muted">{tr('ttl.withoutActivity')}</span>
        </div>
      )}
    </div>
  );
}
