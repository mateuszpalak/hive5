import { useMemo, useState } from 'react';
import type { JsonObject } from '@hive/contracts';
import { Badge, Field, Input, Select, Textarea } from '@/ui';
import { workflowsMessages } from '../messages';
import type { CatalogAction } from '../types';
import { ArtifactFields, num, Section, str, VariablesHelp, type FormProps } from './form-parts';
import { useSyncedDraft } from './use-synced-draft';
import { errorMessage } from '@hive/contracts';

const { t: tr } = workflowsMessages;

function ParamsEditor({ action, value, onChange, nodeIds }: { action: CatalogAction | undefined; value: JsonObject; onChange: (v: JsonObject) => void; nodeIds: string[] }) {
  const props = action?.params?.properties ?? {};
  const keys = Object.keys(props);
  const [raw, setRaw] = useSyncedDraft(() => JSON.stringify(value, null, 2), JSON.stringify(value));
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      {keys.map((k) => (
        <Field key={k} label={`${k}${action?.params?.required?.includes(k) ? ' *' : ''}`} {...(props[k]?.description ? { help: props[k]!.description } : {})}>
          {(p) =>
            k === 'body' || k === 'text' || k === 'description' ? (
              <Textarea
                {...p}
                rows={3}
                className="font-mono text-[13px]"
                value={typeof value[k] === 'string' ? (value[k] as string) : value[k] === undefined ? '' : JSON.stringify(value[k])}
                onChange={(e) => onChange({ ...value, [k]: e.target.value })}
              />
            ) : (
              <Input
                {...p}
                className="font-mono text-[13px]"
                value={typeof value[k] === 'string' ? (value[k] as string) : value[k] === undefined ? '' : JSON.stringify(value[k])}
                onChange={(e) => onChange({ ...value, [k]: e.target.value })}
              />
            )
          }
        </Field>
      ))}
      <Field label={tr('parametersJson')} error={error ?? undefined} help={keys.length ? tr('advancedAllParametersAtOnce') : tr('aJsonObjectValuesMay', { example: '{{…}}' })}>
        {(p) => (
          <Textarea
            {...p}
            rows={5}
            className="font-mono text-[12px]"
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              try {
                const v = JSON.parse(e.target.value || '{}') as unknown;
                if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(tr('expectedObject'));
                setError(null);
                onChange(v as JsonObject);
              } catch (err) {
                setError(tr('invalidJson', { message: errorMessage(err) }));
              }
            }}
          />
        )}
      </Field>
      <VariablesHelp nodeIds={nodeIds} />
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
                      {a.name}
                      {a.installed ? '' : ' (niezainstalowana)'}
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
        <ParamsEditor
          action={action}
          value={(config['params'] && typeof config['params'] === 'object' && !Array.isArray(config['params']) ? config['params'] : {}) as JsonObject}
          onChange={(v) => set('params', v)}
          nodeIds={nodeIds}
        />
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
