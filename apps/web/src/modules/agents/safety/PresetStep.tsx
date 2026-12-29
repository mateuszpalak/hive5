import { AUTONOMY_LEVEL_LABEL } from '@hive/contracts';
import { Choice } from '@/ui';
import { safetyMessages } from './messages';
import { FullNotice } from './fields';
import { PRESET_IDS, SAFETY_PRESETS, type PresetId } from './presets';
import type { SafetySetup } from './use-safety-setup';

function presetFacts(id: PresetId): string[] {
  const { t } = safetyMessages;
  const { level, brake, minimumRestriction, independentReview } = SAFETY_PRESETS[id];
  return [
    `${AUTONOMY_LEVEL_LABEL[level].label}: ${t(`preset.level.${level}`)}`,
    t('preset.brake', { runs: brake.maxRuns, percent: brake.maxFiveHourPercent }),
    t(`preset.network.${minimumRestriction}`),
    t(`preset.gates.${independentReview}`),
  ];
}

export function PresetStep({ setup }: { setup: SafetySetup }) {
  const { t } = safetyMessages.useT();
  const { choice, choose, current } = setup;
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label={t('step.preset.title')} className="grid gap-3 sm:grid-cols-3">
        {([...PRESET_IDS, 'custom'] as const).map((id) => (
          <Choice key={id} checked={choice === id} onChange={() => choose(id)} aria-labelledby={`safety-${id}`}>
            <span className="space-y-1">
              <span id={`safety-${id}`} className="block text-sm font-semibold">
                {t(`preset.${id}`)}
              </span>
              <span className="block text-small text-pretty text-muted">{t(`preset.${id}.lead`)}</span>
            </span>
            {id !== 'custom' && (
              <span className="block space-y-1.5 border-t border-line pt-2.5 text-small text-pretty">
                {presetFacts(id).map((fact) => (
                  <span key={fact} className="block">
                    {fact}
                  </span>
                ))}
              </span>
            )}
          </Choice>
        ))}
      </div>
      <p className="text-small text-pretty text-muted">{t('preset.notTouched')}</p>
      {current && <FullNotice current={current} />}
    </div>
  );
}
