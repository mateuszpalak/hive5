import { useMemo, useState } from 'react';
import type { Json, JsonObject } from '@hive/contracts';
import { Badge, Field, Input, Select, Textarea, useVariableTarget } from '@/ui';
import { workflowsMessages } from '../messages';
import { actionFormMessages } from './action-form.messages';
import type { CatalogAction } from '../types';
import { ArtifactFields, num, Section, str, InsertStepVariable, type FormProps } from './form-parts';
import { useSyncedDraft } from './use-synced-draft';
import { errorMessage, isJsonObject } from '@hive/contracts';

const { t: tr } = workflowsMessages;

const LONG_TEXT_PARAMS: ReadonlySet<string> = new Set(['body', 'text', 'description']);

const paramText = (value: Json | undefined) => (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value));

interface ParamFieldProps {
  name: string;
  required: boolean;
  description: string | undefined;
  value: Json | undefined;
  onChange: (v: string) => void;
  nodeIds: string[];
}

function ParamField({ name, required, description, value, onChange, nodeIds }: ParamFieldProps) {
  const text = paramText(value);
  const target = useVariableTarget(text, onChange);
  const field = { className: 'font-mono text-[13px]', value: text, onFocus: target.onFocus };
  return (
    <Field
      label={`${name}${required ? ' *' : ''}`}
      {...(description ? { help: description } : {})}
      action={<InsertStepVariable nodeIds={nodeIds} onInsert={target.insert} fieldName={name} iconOnly />}
    >
      {(p) =>
        LONG_TEXT_PARAMS.has(name) ? <Textarea {...p} {...field} rows={3} onChange={(e) => onChange(e.target.value)} /> : <Input {...p} {...field} onChange={(e) => onChange(e.target.value)} />
      }
    </Field>
  );
}

function ParamsEditor({ action, value, onChange, nodeIds }: { action: CatalogAction | undefined; value: JsonObject; onChange: (v: JsonObject) => void; nodeIds: string[] }) {
  const props = action?.params?.properties ?? {};
  const keys = Object.keys(props);
  const [raw, setRaw] = useSyncedDraft(() => JSON.stringify(value, null, 2), JSON.stringify(value));
  const [error, setError] = useState<string | null>(null);
  const editRaw = (text: string) => {
    setRaw(text);
    try {
      const v = JSON.parse(text || '{}') as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(tr('expectedObject'));
      setError(null);
      onChange(v as JsonObject);
    } catch (err) {
      setError(tr('invalidJson', { message: errorMessage(err) }));
    }
  };
  const rawTarget = useVariableTarget(raw, editRaw);
  return (
    <div className="space-y-3">
      {keys.map((k) => (
        <ParamField
          key={k}
          name={k}
          required={!!action?.params?.required?.includes(k)}
          description={props[k]?.description}
          value={value[k]}
          onChange={(v) => onChange({ ...value, [k]: v })}
          nodeIds={nodeIds}
        />
      ))}
      <Field
        label={tr('parametersJson')}
        error={error ?? undefined}
        help={keys.length ? tr('advancedAllParametersAtOnce') : tr('aJsonObjectValuesMay', { example: '{{…}}' })}
        action={keys.length === 0 && <InsertStepVariable nodeIds={nodeIds} onInsert={rawTarget.insert} fieldName={tr('parametersJson')} iconOnly />}
      >
        {(p) => <Textarea {...p} rows={5} className="font-mono text-[12px]" value={raw} onFocus={rawTarget.onFocus} onChange={(e) => editRaw(e.target.value)} />}
      </Field>
    </div>
  );
}

export function ActionForm({ config, set, catalog, nodeIds }: FormProps) {
  const actions = useMemo(() => catalog?.actions ?? [], [catalog]);
  const current = str(config['action']);
  const action = actions.find((a) => a.name === current);
  const byApp = useMemo(() => {
    const m = new Map<string, CatalogAction[]>();
    for (const a of actions) m.set(a.app, [...(m.get(a.app) ?? []), a]);
    return [...m.entries()];
  }, [actions]);
  return (
    <>
      <Section title={tr('action')}>
        <Field label={tr('action')} {...(action ? { help: action.description } : {})}>
          {(p) => (
            <Select {...p} value={current} onChange={(e) => set('action', e.target.value)}>
              <option value="">{tr('pickAnAction')}</option>
              {!action && current && <option value={current}>{current}</option>}
              {byApp.map(([app, list]) => (
                <optgroup key={app} label={app === 'hive' ? 'Hive5' : app}>
                  {list.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.installed ? a.name : actionFormMessages.t('notInstalled', { name: a.name })}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          )}
        </Field>
        {action && !action.installed && <Badge tone="warning">{tr('theAppIsNotInstalled', { app: action.app })}</Badge>}
      </Section>
      <Section title={tr('parameters')}>
        <ParamsEditor action={action} value={isJsonObject(config['params']) ? config['params'] : {}} onChange={(v) => set('params', v)} nodeIds={nodeIds} />
      </Section>
      <Section title={tr('advanced')}>
        <Field label={tr('retriesOnError')}>
          {(p) => <Input {...p} type="number" min={0} max={5} value={num(config['retries'])} onChange={(e) => set('retries', e.target.value === '' ? undefined : Number(e.target.value))} />}
        </Field>
        <ArtifactFields config={config} set={set} />
      </Section>
    </>
  );
}
