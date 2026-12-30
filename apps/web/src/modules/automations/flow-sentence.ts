import type { TriggerKind } from './types';
import { automationsListMessages } from './list.messages';

const { t } = automationsListMessages;

export function flowSentence(kind: TriggerKind, trigger: string, actions: readonly string[]): string {
  const steps = actions.map((step) => step.charAt(0).toLocaleLowerCase() + step.slice(1));
  if (!steps.length) return trigger;
  const [first, ...rest] = kind === 'schedule' ? [`${trigger}: ${steps[0]}`, ...steps.slice(1)] : [trigger, ...steps];
  return rest.reduce<string>((before, step) => t('then', { before, step }), first ?? trigger);
}
