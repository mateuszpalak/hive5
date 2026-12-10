import { Plus, X } from 'lucide-react';
import { MAX_REVIEWERS, type Json, type JsonObject } from '@hive/contracts';
import { Button, Field, Select } from '@/ui';
import { useProviders } from '../api';
import { workflowsMessages } from '../messages';
import type { CatalogAgent } from '../types';
import { str, type FormProps } from './form-parts';

const { t: tr } = workflowsMessages;

export function stepReviewerValue(config: JsonObject): '' | 'off' | 'list' {
  const list = config['reviewers'];
  if (!Array.isArray(list)) return '';
  return list.length === 0 ? 'off' : 'list';
}

const AUTO = 'auto';
const SEP = '/';
const reviewerOption = (r: unknown): string => {
  const x = (r ?? {}) as { kind?: unknown; provider?: unknown; model?: unknown };
  return x.kind === 'model' ? `${str(x.provider)}${SEP}${str(x.model)}` : AUTO;
};
const reviewerFromOption = (v: string): JsonObject => {
  if (v === AUTO) return { kind: 'different_from_author' };
  const at = v.indexOf(SEP);
  const provider = at < 0 ? v : v.slice(0, at);
  const model = at < 0 ? '' : v.slice(at + 1);
  return model ? { kind: 'model', provider, model } : { kind: 'model', provider };
};

export function StepReviewerFields({ config, set, nodeIds }: { config: JsonObject; set: FormProps['set']; nodeIds: string[] }) {
  const providers = (useProviders().data ?? []).filter((p) => p.available);
  const mode = stepReviewerValue(config);
  const list = Array.isArray(config['reviewers']) ? (config['reviewers'] as Json[]) : [];
  const authorStep = str(config['authorStep']);
  const setList = (next: Json[]) => set('reviewers', next);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <Field label={tr('stepReviewer')}>
          {(p) => (
            <Select
              {...p}
              value={mode}
              onChange={(e) => {
                const next = e.target.value;
                if (next === '') set('reviewers', undefined);
                else if (next === 'off') set('reviewers', []);
                else {
                  set('reviewers', [{ kind: 'different_from_author' }]);
                  set('provider', undefined);
                  set('model', undefined);
                }
              }}
            >
              <option value="">{tr('defaultAgentSetting')}</option>
              <option value="list">{tr('reviewerList')}</option>
              <option value="off">{tr('reviewerOff')}</option>
            </Select>
          )}
        </Field>
        {mode !== 'off' && (
          <Field label={tr('authorStep')}>
            {(p) => (
              <Select {...p} value={authorStep} onChange={(e) => set('authorStep', e.target.value || undefined)}>
                <option value="">{tr('authorStepAuto')}</option>
                {[...nodeIds, ...(authorStep && !nodeIds.includes(authorStep) ? [authorStep] : [])].map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
      </div>
      {mode === 'list' &&
        list.map((r, i) => {
          const value = reviewerOption(r);
          const known = value === AUTO || providers.some((prov) => prov.models.some((m) => `${prov.id}${SEP}${m.id}` === value));
          return (
            <div key={i} className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Field label={tr('reviewerN', { n: i + 1 })}>
                  {(p) => (
                    <Select {...p} value={value} onChange={(e) => setList(list.map((x, k) => (k === i ? reviewerFromOption(e.target.value) : x)))}>
                      <option value={AUTO}>{tr('reviewerAuto')}</option>
                      {providers.map((prov) => (
                        <optgroup key={prov.id} label={prov.name}>
                          {prov.models.map((m) => (
                            <option key={m.id} value={`${prov.id}${SEP}${m.id}`}>
                              {m.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                      {!known && <option value={value}>{value.replace(SEP, ' ')}</option>}
                    </Select>
                  )}
                </Field>
              </div>
              {list.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  icon={<X className="size-4" />}
                  aria-label={tr('removeReviewerN', { n: i + 1 })}
                  onClick={() => setList(list.filter((_, k) => k !== i))}
                />
              )}
            </div>
          );
        })}
      {mode === 'list' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {list.length < MAX_REVIEWERS && (
            <Button type="button" variant="outline" size="sm" icon={<Plus className="size-4" />} onClick={() => setList([...list, { kind: 'different_from_author' }])}>
              {tr('addReviewer')}
            </Button>
          )}
          {list.length > 1 && <span className="text-xs text-muted">{tr('reviewerCost', { n: list.length })}</span>}
        </div>
      )}
      <p className="text-xs text-muted">{tr('stepReviewerHelp')}</p>
    </div>
  );
}

export function StepModelFields({ config, set, agent }: { config: JsonObject; set: FormProps['set']; agent: CatalogAgent | undefined }) {
  const providers = useProviders().data ?? [];
  const byRule = stepReviewerValue(config) === 'list';
  const usable = providers.filter((p) => p.available);
  const provider = str(config['provider']);
  const model = str(config['model']);
  const effective = provider || agent?.provider || '';
  const listed = providers.find((p) => p.id === effective)?.models ?? [];
  const models = model && !listed.some((m) => m.id === model) ? [...listed, { id: model, label: model }] : listed;
  const agentProviderName = agent?.provider ? (providers.find((p) => p.id === agent.provider)?.name ?? agent.provider) : '';
  const otherProvider = provider !== '' && provider !== agent?.provider;
  const agentModelLabel = agent?.model ? (listed.find((m) => m.id === agent.model)?.label ?? agent.model) : '';
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-2">
        <Field label={tr('stepProvider')}>
          {(p) => (
            <Select
              {...p}
              value={provider}
              disabled={byRule}
              onChange={(e) => {
                set('provider', e.target.value || undefined);
                set('model', undefined);
              }}
            >
              <option value="">{agentProviderName ? tr('agentDefaultNamed', { name: agentProviderName }) : tr('defaultAgentSetting')}</option>
              {usable.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
              {provider && !usable.some((x) => x.id === provider) && <option value={provider}>{provider}</option>}
            </Select>
          )}
        </Field>
        <Field label={tr('stepModel')}>
          {(p) => (
            <Select {...p} value={model} disabled={byRule} onChange={(e) => set('model', e.target.value || undefined)}>
              <option value="">{otherProvider ? tr('providerDefaultModel') : agentModelLabel ? tr('agentDefaultNamed', { name: agentModelLabel }) : tr('default')}</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <p className="text-xs text-muted">{byRule ? tr('stepModelByRule') : tr('stepModelHelp')}</p>
    </div>
  );
}
