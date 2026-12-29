import { variablesFor, type Draft } from '../logic';
import type { AutomationOptions } from '../types';
import { wizardMessages } from './wizard.messages';

const { t } = wizardMessages;

export interface VariableGroup {
  label: string;
  names: string[];
}

const isTaskVariable = (name: string) => name.startsWith('task.');
const isActionVariable = (name: string) => name.startsWith('actions.');

export function variableGroups(draft: Draft, options: AutomationOptions | undefined, actionIndex = 0): VariableGroup[] {
  const common = options?.variables ?? ['automation.name', 'date', 'now'];
  const trigger = variablesFor(draft, options).filter((name) => !common.includes(name));
  const before = draft.actions.slice(0, actionIndex);
  const results = before.map((action, i) => `actions.${action.id ?? i}.result`);
  const createdTask = before.some((action) => action.kind === 'create_task') ? [...new Set(['task.id', ...common.filter(isTaskVariable)])] : [];
  const earlier = [...results, ...createdTask].filter((name) => !trigger.includes(name));
  return [
    { label: t('variables.trigger'), names: trigger },
    { label: t('variables.earlier'), names: earlier },
    { label: t('variables.always'), names: common.filter((name) => !isTaskVariable(name) && !isActionVariable(name)) },
  ].filter((group) => group.names.length > 0);
}

export function insertAt(value: string, token: string, start: number, end: number): { value: string; caret: number } {
  return { value: value.slice(0, start) + token + value.slice(end), caret: start + token.length };
}
