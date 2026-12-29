import type { AgentChainLimits } from '@hive/contracts';
import { Field, Input } from '@/ui';
import { guardMessages } from './guard.messages';

const { t } = guardMessages;

export type LimitsForm = { runs: string; percent: string };

export const clampInt = (v: string, min: number, max: number): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

export function LimitsFields({ value, onChange }: { value: LimitsForm; onChange: (v: LimitsForm) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t('settings.runs')} help={t('settings.runsHelp')}>
        {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={100} value={value.runs} onChange={(e) => onChange({ ...value, runs: e.target.value })} />}
      </Field>
      <Field label={t('settings.percent')} help={t('settings.percentHelp')}>
        {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={100} value={value.percent} onChange={(e) => onChange({ ...value, percent: e.target.value })} />}
      </Field>
    </div>
  );
}

export const toForm = (l: AgentChainLimits) => ({ runs: String(l.maxRuns), percent: String(l.maxFiveHourPercent) });
export const fromForm = (f: LimitsForm): AgentChainLimits | null => {
  const maxRuns = clampInt(f.runs, 1, 100);
  const maxFiveHourPercent = clampInt(f.percent, 1, 100);
  return maxRuns !== null && maxFiveHourPercent !== null ? { maxRuns, maxFiveHourPercent } : null;
};
