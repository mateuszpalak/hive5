import { useId } from 'react';
import { DEFAULT_CHANNEL_TTL_DAYS } from '@hive/contracts';
import { Select, Switch } from '@/ui';
import { daysLabel, TTL_CHOICES } from '../ttl';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

export function TtlField({ value, onChange, disabled }: { value: number | null; onChange: (v: number | null) => void; disabled?: boolean }) {
  const id = useId();
  const on = value !== null;
  const choices: number[] = [...TTL_CHOICES];
  if (value !== null && !choices.includes(value)) choices.push(value);
  choices.sort((a, b) => a - b);
  return (
    <div className="flex items-start gap-3 rounded-lg border border-line-strong px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{tr('ttl.label')}</span>
        {on ? (
          <>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-small text-muted">
              <label htmlFor={id}>{tr('ttl.archiveAfter')}</label>
              <Select id={id} controlSize="sm" className="w-28" value={String(value)} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
                {choices.map((d) => (
                  <option key={d} value={d}>
                    {daysLabel(d)}
                  </option>
                ))}
              </Select>
              <span>{tr('ttl.withoutActivity')}</span>
            </div>
            <p className="mt-1.5 text-xs text-subtle">{tr('ttl.onHint')}</p>
          </>
        ) : (
          <p className="mt-0.5 text-small text-muted">{tr('ttl.off')}</p>
        )}
      </div>
      <Switch checked={on} disabled={disabled} label={tr('ttl.label')} onChange={(v) => onChange(v ? DEFAULT_CHANNEL_TTL_DAYS : null)} />
    </div>
  );
}
