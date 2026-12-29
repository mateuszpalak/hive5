import type { ReactNode } from 'react';
import { Field, Input, InsertVariable, Textarea, useVariableTarget, type VariableGroup } from '@/ui';
import { automationsMessages } from '../messages';
import { wizardMessages } from './wizard.messages';

const { t } = wizardMessages;

interface VariableFieldProps {
  label: string;
  help?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  groups: VariableGroup[];
  rows?: number;
  placeholder?: string;
  className?: string;
}

export function VariableField({ label, help, value, onChange, groups, rows, placeholder, className }: VariableFieldProps) {
  const target = useVariableTarget(value, onChange);
  const example = `{{${groups[0]?.names[0] ?? 'date'} | ${automationsMessages.t('fallbackWord')}}}`;
  const shared = { value, placeholder, className, onFocus: target.onFocus };
  return (
    <Field label={label} help={help} action={<InsertVariable groups={groups} onInsert={target.insert} hint={t('variables.fallback', { example })} fieldName={label} iconOnly={!rows} />}>
      {(p) => (rows ? <Textarea {...p} {...shared} rows={rows} onChange={(e) => onChange(e.target.value)} /> : <Input {...p} {...shared} onChange={(e) => onChange(e.target.value)} />)}
    </Field>
  );
}
