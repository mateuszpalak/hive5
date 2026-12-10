import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import type { Json, JsonObject } from '@hive/contracts';
import { Field, Input, Switch, Textarea } from '@/ui';
import { workflowsMessages } from '../messages';
import type { Catalog } from '../types';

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

export function VariablesHelp({ nodeIds, onInsert }: { nodeIds: string[]; onInsert?: (v: string) => void }) {
  const vars = ['task.title', 'task.description', tr('var.contextKey'), 'prev.result', ...nodeIds.slice(0, 8).map((id) => `steps.${id}.result`), tr('var.artifactTitle'), 'lastRejection.comment'];
  return (
    <div className="rounded-xl bg-fill p-3 text-xs text-muted">
      <p className="mb-1.5">
        {rich('variablesHelp', {
          braces: <code className="font-mono">{'{{…}}'}</code>,
          defaultFilter: <code className="font-mono">| default: "…"</code>,
          jsonFilter: <code className="font-mono">| json</code>,
        })}
      </p>
      <div className="flex flex-wrap gap-1">
        {vars.map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => onInsert?.(`{{${v}}}`)}
            className="rounded-sm bg-surface px-1.5 py-0.5 font-mono text-xs text-fg ring-1 ring-border-faint transition-colors hover:ring-border-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {`{{${v}}}`}
          </button>
        ))}
      </div>
    </div>
  );
}

export function TemplateArea({
  label,
  value,
  onChange,
  nodeIds,
  rows = 5,
  help,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  nodeIds: string[];
  rows?: number;
  help?: string;
  placeholder?: string;
}) {
  return (
    <div className="space-y-2">
      <Field label={label} {...(help ? { help } : {})}>
        {(p) => <Textarea {...p} rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="font-mono text-[13px]" />}
      </Field>
      <VariablesHelp nodeIds={nodeIds} onInsert={(v) => onChange(value ? `${value}${value.endsWith(' ') || value.endsWith('\n') ? '' : ' '}${v}` : v)} />
    </div>
  );
}

export function ArtifactFields({ config, set }: { config: JsonObject; set: (k: string, v: Json | undefined) => void }) {
  const a = config['artifact'];
  const obj = a && typeof a === 'object' && !Array.isArray(a) ? (a as JsonObject) : null;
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
