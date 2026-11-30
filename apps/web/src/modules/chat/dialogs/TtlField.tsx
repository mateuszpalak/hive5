import { useId } from 'react';
import { DEFAULT_CHANNEL_TTL_DAYS } from '@hive/contracts';
import { Select, Switch } from '@/ui';
import { afterDaysLabel, daysLabel, TTL_CHOICES } from '../ttl';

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
            Kanał tymczasowy
          </label>
          <p className="text-xs text-muted">
            {on
              ? `Zostanie zarchiwizowany ${afterDaysLabel(value)} bez aktywności. Każda wiadomość lub „Przedłuż” odlicza czas od nowa; archiwum można nadal czytać i przeszukiwać.`
              : 'Na incydent, PR lub zadanie: po okresie bezczynności kanał sam trafi do archiwum.'}
          </p>
        </div>
        <Switch checked={on} disabled={disabled} label="Kanał tymczasowy" onChange={(v) => onChange(v ? DEFAULT_CHANNEL_TTL_DAYS : null)} />
      </div>
      {on && (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted">Archiwizuj po</span>
          <Select id={id} className="w-32" value={String(value)} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
            {choices.map((d) => (
              <option key={d} value={d}>
                {daysLabel(d)}
              </option>
            ))}
          </Select>
          <span className="text-muted">bez aktywności</span>
        </div>
      )}
    </div>
  );
}
