import { useState, type ReactNode } from 'react';
import { AUTONOMY_LEVEL_LABEL, autonomyLevelsFor } from '@hive/contracts';
import { Badge, Choice, Field, Input, Switch } from '@/ui';
import { clampInt, LimitsFields, toForm, type LimitsForm } from '../chain-limits-fields';
import { SwitchRow } from '../egress';
import { egressMessages } from '../egress.messages';
import { guardMessages } from '../guard.messages';
import { networkMessages } from '../network.messages';
import { safetyMessages } from './messages';
import { brakeIsValid, gatesAreValid, type NetworkRestriction, type OrgLevel, type SafetyTarget, type SafetyValues } from './model';

export interface PartFieldsProps {
  current: SafetyValues;
  target: SafetyTarget;
  onChange: (values: Partial<SafetyTarget>) => void;
}

const ORG_LEVELS = autonomyLevelsFor('org').filter((level): level is OrgLevel => level !== 'full');

export function FullNotice({ current }: { current: SafetyValues }) {
  const { t } = safetyMessages.useT();
  return current.level === 'full' ? <p className="text-sm text-pretty">{t('fullNow')}</p> : null;
}

function OptionRow({ checked, onPick, title, now, children }: { checked: boolean; onPick: () => void; title: string; now: boolean; children: ReactNode }) {
  const { t } = safetyMessages.useT();
  return (
    <Choice checked={checked} onChange={onPick} className="gap-0.5 px-3 py-2.5">
      <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
        {title}
        {now && <Badge tone="tag">{t('now')}</Badge>}
      </span>
      <span className="text-small text-pretty text-muted">{children}</span>
    </Choice>
  );
}

export function AutonomyFields({ current, target, onChange }: PartFieldsProps) {
  const { t } = guardMessages.useT();
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label={t('autonomy.legend')} className="space-y-2">
        {ORG_LEVELS.map((level) => (
          <OptionRow
            key={level}
            checked={target.level === level}
            now={current.level === level}
            title={`${AUTONOMY_LEVEL_LABEL[level].label}: ${t(`level.${level}.title`)}`}
            onPick={() => onChange({ level })}
          >
            {t(`level.${level}.description`)}
          </OptionRow>
        ))}
      </div>
      <FullNotice current={current} />
      <p className="text-small text-pretty text-muted">{safetyMessages.t('noFull')}</p>
    </div>
  );
}

export function BrakeFields({ target, onChange }: PartFieldsProps) {
  const { t } = safetyMessages.useT();
  const [form, setForm] = useState<LimitsForm>(() => (brakeIsValid(target) ? toForm(target) : { runs: '', percent: '' }));
  const change = (next: LimitsForm) => {
    setForm(next);
    onChange({ maxRuns: clampInt(next.runs, 1, 100) ?? NaN, maxFiveHourPercent: clampInt(next.percent, 1, 100) ?? NaN });
  };
  return (
    <div className="space-y-2">
      <LimitsFields value={form} onChange={change} />
      {!brakeIsValid(target) && (
        <p role="alert" className="text-small text-danger">
          {t('brake.invalid')}
        </p>
      )}
    </div>
  );
}

const restrictionsOffered = (current: NetworkRestriction): NetworkRestriction[] => (current === 'default' ? ['binding', 'default', 'open'] : ['binding', 'open']);

export function NetworkFields({ current, target, onChange }: PartFieldsProps) {
  const { t } = safetyMessages.useT();
  const network = networkMessages.useT();
  const egress = egressMessages.useT();
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label={t('field.restriction')} className="space-y-2">
        {restrictionsOffered(current.restriction).map((restriction) => (
          <OptionRow
            key={restriction}
            checked={target.restriction === restriction}
            now={current.restriction === restriction}
            title={t(`restriction.${restriction}`)}
            onPick={() => onChange({ restriction })}
          >
            {t(`restriction.${restriction}.help`)}
          </OptionRow>
        ))}
      </div>
      <SwitchRow label={egress.t('includeDefaults')} help={egress.t('includeDefaultsHelp')} checked={target.includeDefaults} onChange={(includeDefaults) => onChange({ includeDefaults })} />
      <SwitchRow label={network.t('permExtra')} help={network.t('permExtraHelp')} checked={target.agentExtraDomains} onChange={(agentExtraDomains) => onChange({ agentExtraDomains })} />
      <SwitchRow label={network.t('permFull')} help={network.t('permFullHelp')} checked={target.agentFullAccess} onChange={(agentFullAccess) => onChange({ agentFullAccess })} />
      {current.restriction === 'default' && <p className="text-small text-pretty text-muted">{t('network.savingBinds')}</p>}
    </div>
  );
}

export function GateFields({ target, onChange }: PartFieldsProps) {
  const { t } = safetyMessages.useT();
  const [approvals, setApprovals] = useState(() => (target.minApprovals ? String(target.minApprovals) : ''));
  const change = (text: string) => {
    const digits = text.replace(/[^\d]/g, '');
    setApprovals(digits);
    onChange({ minApprovals: digits === '' ? null : Number(digits) });
  };
  return (
    <div className="space-y-4">
      <Field label={t('field.minApprovals')} help={t('gates.minHelp')} error={gatesAreValid(target) ? undefined : t('gates.minInvalid')}>
        {(p) => <Input {...p} inputMode="numeric" className="max-w-32" value={approvals} onChange={(e) => change(e.target.value)} />}
      </Field>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">
          {t('field.independentReview')}
          <span className="block text-small text-muted">{t('gates.independentHelp')}</span>
        </span>
        <Switch checked={target.independentReview} label={t('field.independentReview')} onChange={(independentReview) => onChange({ independentReview })} />
      </div>
      <p className="text-small text-pretty text-muted">{t('gates.kept')}</p>
    </div>
  );
}
