import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import type { Json, JsonObject } from '@hive/contracts';
import { Field, Input, InsertVariable, Switch, Textarea, useVariableTarget, type InsertVariableProps } from '@/ui';
import { workflowsMessages } from '../messages';
import type { Catalog } from '../types';
import { isJsonObject } from '@hive/contracts';

const { t: tr, rich } = workflowsMessages;

export const str = (v: unknown) => (typeof v === 'string' ? v : '');
export const num = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'string' ? v : '');

export interface FormProps {
  config: JsonObject;
  set: (key: string, value: Json | undefined) => void;
  catalog: Catalog | undefined;
  nodeIds: string[];
  locked?: boolean;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-border-faint pt-4 first:border-t-0 first:pt-0">
      <h4 className="text-sm font-semibold text-fg">{title}</h4>
      {children}
    </section>
  );
}

function stepVariables(nodeIds: string[]): string[] {
  return ['task.title', 'task.description', tr('var.contextKey'), 'prev.result', ...nodeIds.map((id) => `steps.${id}.result`), tr('var.artifactTitle'), 'lastRejection.comment'];
}

export function InsertStepVariable({ nodeIds, ...rest }: { nodeIds: string[] } & Pick<InsertVariableProps, 'onInsert' | 'fieldName' | 'iconOnly'>) {
  const hint = rich('variablesHelp', {
    defaultFilter: <code className="font-mono">| default: "…"</code>,
    jsonFilter: <code className="font-mono">| json</code>,
  });
  return <InsertVariable groups={[{ names: stepVariables(nodeIds) }]} hint={hint} {...rest} />;
}

export function TemplateArea({
  label,
  value,
  onChange,
  nodeIds,
  rows = 5,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  nodeIds: string[];
  rows?: number;
  placeholder?: string;
}) {
  const target = useVariableTarget(value, onChange);
  return (
    <Field label={label} action={<InsertStepVariable nodeIds={nodeIds} onInsert={target.insert} fieldName={label} />}>
      {(p) => <Textarea {...p} rows={rows} value={value} placeholder={placeholder} onFocus={target.onFocus} onChange={(e) => onChange(e.target.value)} className="font-mono text-[13px]" />}
    </Field>
  );
}

export function ArtifactFields({ config, set }: { config: JsonObject; set: (k: string, v: Json | undefined) => void }) {
  const a = config['artifact'];
  const obj = isJsonObject(a) ? a : null;
  const enabled = !!obj || a === true || (typeof a === 'string' && a !== '');
  const name = obj ? str(obj['name']) : typeof a === 'string' ? a : '';
  const title = obj ? str(obj['title']) : '';
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">{tr('saveTheResultAsAn')}</span>
        <Switch checked={enabled} label={tr('saveArtifact')} onChange={(v) => set('artifact', v ? { name: name || tr('result'), title } : undefined)} />
      </div>
      {enabled && (
        <div className="grid grid-cols-2 gap-2">
          <Field label={tr('name')} help={tr('eGPrdForThe')}>
            {(p) => <Input {...p} value={name} onChange={(e) => set('artifact', { name: e.target.value, title })} />}
          </Field>
          <Field label={tr('documentTitle')}>{(p) => <Input {...p} value={title} placeholder="{{task.title}}" onChange={(e) => set('artifact', { name, title: e.target.value })} />}</Field>
        </div>
      )}
    </div>
  );
}

export function LockNote({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="flex items-start gap-2 rounded-xl bg-fill px-3 py-2.5 text-xs text-muted">
      <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
