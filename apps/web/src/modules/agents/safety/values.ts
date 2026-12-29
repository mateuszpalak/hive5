import { AUTONOMY_LEVEL_LABEL } from '@hive/contracts';
import { safetyMessages } from './messages';
import type { SafetyField, SafetyRow, SafetyValues } from './model';

const { t } = safetyMessages;

export function valueText(field: SafetyField, values: SafetyValues): string {
  switch (field) {
    case 'level':
      return AUTONOMY_LEVEL_LABEL[values.level].label;
    case 'maxRuns':
      return String(values.maxRuns);
    case 'maxFiveHourPercent':
      return `${values.maxFiveHourPercent}%`;
    case 'restriction':
      return t(`restriction.${values.restriction}`);
    case 'minApprovals':
      return values.minApprovals === null ? t('value.none') : String(values.minApprovals);
    case 'includeDefaults':
      return t(values.includeDefaults ? 'value.included' : 'value.notIncluded');
    case 'agentExtraDomains':
    case 'agentFullAccess':
      return t(values[field] ? 'value.permitted' : 'value.notPermitted');
    case 'independentReview':
      return t(values.independentReview ? 'value.required' : 'value.notRequired');
  }
}

export const changesText = (rows: readonly SafetyRow[]): string => rows.map((row) => `${t(`field.${row.field}`)}: ${valueText(row.field, row.after)}`).join(' · ');
