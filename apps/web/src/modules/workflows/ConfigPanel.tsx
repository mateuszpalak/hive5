import { RunnerSelect, ServerSandboxWarning } from '@/shell';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Lock, Plus, Trash2, X } from 'lucide-react';
import { MAX_REVIEWERS, type Json, type JsonObject, type WorkflowNodeKind } from '@hive/contracts';
import { Badge, Button, cn, Field, Input, Select, Switch, Textarea } from '@/ui';
import { edgeKind, type HiveFlowEdge, type HiveFlowNode } from './graph-utils';
import { NODE_KIND_META } from './meta';
import type { Catalog, CatalogAction, CatalogAgent } from './types';
import { useProviders } from './api';
import { ROLE_OPTIONS } from './gate-logic';
import { workflowsMessages } from './messages';

const { t: tr, rich } = workflowsMessages;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'string' ? v : '');

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-subtle">{title}</h4>
      {children}
    </section>
  );
}

/** Clickable list of template variables (inserted at the end of the focused field by the caller). */
function VariablesHelp({ nodeIds, onInsert }: { nodeIds: string[]; onInsert?: (v: string) => void }) {
  const vars = ['task.title', 'task.description', tr('var.contextKey'), 'prev.result', ...nodeIds.slice(0, 8).map((id) => `steps.${id}.result`), tr('var.artifactTitle'), 'lastRejection.comment'];
  return (
    <div className="rounded-lg bg-surface-2 p-2.5 text-xs text-muted">
      <p className="mb-1.5">
        {rich('variablesHelp', {
          braces: <code className="font-mono">{'{{…}}'}</code>,
          defaultFilter: <code className="font-mono">| default: "…"</code>,
          jsonFilter: <code className="font-mono">| json</code>,
        })}
      </p>
      <div className="flex flex-wrap gap-1">
        {vars.map((v) => (
          <button key={v} type="button" onClick={() => onInsert?.(`{{${v}}}`)} className="rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] text-fg ring-1 ring-border hover:ring-accent">
            {`{{${v}}}`}
          </button>
        ))}
      </div>
    </div>
  );
}

function TemplateArea({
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

function ArtifactFields({ config, set }: { config: JsonObject; set: (k: string, v: Json | undefined) => void }) {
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

/**
 * PLQ-539: provider and model of one agent step; empty = the agent's own settings. Switching the
 * provider clears the model (the server then takes that provider's recommended model), so a Codex
 * step never keeps a Claude model id. A stored value the provider no longer lists stays selectable.
 */
/** PLQ-540 / PLQ-541: the step's reviewer mode: '' = agent setting, 'off' = none, 'list' = the step's reviewers */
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

/**
 * PLQ-540 / PLQ-541 (D52): who reviews in this step. The step's own reviewers (up to 3, each
 * "different from the author" or a model) choose the provider and model of each run, so the
 * provider / model fields above are cleared and locked; with several reviewers the step starts one
 * run per reviewer and merges the findings. "Code written by" names the step whose run wrote the
 * code (default: the steps that work in the task worktree).
 */
function StepReviewerFields({ config, set, nodeIds }: { config: JsonObject; set: FormProps['set']; nodeIds: string[] }) {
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

function StepModelFields({ config, set, agent }: { config: JsonObject; set: FormProps['set']; agent: CatalogAgent | undefined }) {
  const providers = useProviders().data ?? [];
  // PLQ-540 / PLQ-541: the step's reviewers choose the provider and model of each run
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

/** value of the agent picker: `<slug>` for Hive5 agents, `a2a:<slug>` for remote A2A agents */
export function agentChoiceValue(config: Record<string, unknown>, catalog: Catalog | undefined): string {
  const remote = str(config['remoteAgent']) || str(config['remoteAgentId']);
  if (remote) {
    const r = (catalog?.remoteAgents ?? []).find((x) => x.slug === remote || x.id === remote);
    return `a2a:${r?.slug ?? remote}`;
  }
  const current = str(config['agentId']) || str(config['agentSlug']);
  return (catalog?.agents ?? []).find((a) => a.id === current || a.slug === current)?.slug ?? '';
}

function AgentForm({ config, set, catalog, nodeIds }: FormProps) {
  const agents = catalog?.agents ?? [];
  const remoteAgents = catalog?.remoteAgents ?? [];
  const remote = str(config['remoteAgent']) || str(config['remoteAgentId']);
  const current = remote || str(config['agentId']) || str(config['agentSlug']);
  const known = remote ? remoteAgents.some((r) => r.slug === remote || r.id === remote) : agents.some((a) => a.id === current || a.slug === current);
  const choose = (value: string) => {
    if (value.startsWith('a2a:')) {
      set('remoteAgent', value.slice(4));
      set('remoteAgentId', undefined);
      set('agentSlug', undefined);
      set('agentId', undefined);
    } else {
      set('agentSlug', value);
      set('agentId', undefined);
      set('remoteAgent', undefined);
      set('remoteAgentId', undefined);
    }
  };
  return (
    <>
      <Section title="Agent">
        <Field label="Agent" help={agents.length === 0 && remoteAgents.length === 0 ? tr('noAgentsInTheOrganization') : remote ? tr('remoteA2aAgentItGets') : undefined}>
          {(p) =>
            agents.length || remoteAgents.length ? (
              <Select {...p} value={known ? agentChoiceValue(config, catalog) : ''} onChange={(e) => choose(e.target.value)}>
                <option value="">{tr('pickAnAgent')}</option>
                {agents.length > 0 && (
                  <optgroup label={tr('hive5Agents')}>
                    {agents.map((a) => (
                      <option key={a.id} value={a.slug}>
                        {a.name}
                        {a.role ? ` · ${a.role}` : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
                {remoteAgents.length > 0 && (
                  <optgroup label={tr('remoteAgentsA2a')}>
                    {remoteAgents.map((r) => (
                      <option key={r.id} value={`a2a:${r.slug}`}>
                        {r.name} · A2A
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
            ) : (
              <Input {...p} value={str(config['agentSlug'])} placeholder="code-reviewer" onChange={(e) => set('agentSlug', e.target.value)} />
            )
          }
        </Field>
        {!known && current && (agents.length > 0 || remoteAgents.length > 0) && (
          <p className="text-xs text-warning">{remote ? tr('theRemoteAgentIsNot', { current }) : tr('theAgentIsNotInstalled', { current })}</p>
        )}
        <TemplateArea
          label={tr('instruction')}
          value={str(config['instruction'])}
          onChange={(v) => set('instruction', v)}
          nodeIds={nodeIds}
          rows={7}
          placeholder={tr('prepareATechnicalPlanFor', { variable: '{{task.title}}' })}
        />
      </Section>
      <Section title={tr('result2')}>
        <ArtifactFields config={config} set={set} />
      </Section>
      <Section title={tr('advanced')}>
        {!remote && <StepModelFields config={config} set={set} agent={agents.find((a) => a.id === current || a.slug === current)} />}
        {!remote && <StepReviewerFields config={config} set={set} nodeIds={nodeIds} />}
        <div className="grid grid-cols-2 gap-2">
          <Field label={tr('retries')}>
            {(p) => <Input {...p} type="number" min={0} max={5} value={num(config['retries'])} onChange={(e) => set('retries', e.target.value === '' ? undefined : Number(e.target.value))} />}
          </Field>
          <Field label={tr('limitMin')}>
            {(p) => <Input {...p} type="number" min={0} value={num(config['timeoutMinutes'])} onChange={(e) => set('timeoutMinutes', e.target.value === '' ? undefined : Number(e.target.value))} />}
          </Field>
        </div>
        {!remote && (
          <Field label={tr('whereTheAgentRuns')} help={tr('overridesTheAgentSDefault')}>
            {(p) => (
              <>
                <RunnerSelect {...p} value={str(config['runner']) || null} defaultLabel={tr('defaultAgentSetting')} onChange={(v) => set('runner', v ?? undefined)} />
                <ServerSandboxWarning target={str(config['runner']) || null} />
              </>
            )}
          </Field>
        )}
      </Section>
    </>
  );
}

/** Shown on gates a member cannot change (server: PUT /api/workflows/:id → 403). */
export const approvalLockMessage = () => tr('approvalLock');

function LockNote({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="flex items-start gap-2 rounded-lg bg-accent-soft px-3 py-2 text-xs text-warning">
      <Lock className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function ApprovalForm({ config, set, catalog, nodeIds, locked }: FormProps) {
  const approvers = config['approvers'];
  const mode = Array.isArray(approvers) ? 'specific' : approvers === 'project_admins' || approvers === 'org_admins' ? 'admins' : 'starter';
  const selected = new Set(Array.isArray(approvers) ? approvers.map(String) : []);
  const required = Array.isArray(config['requiredArtifacts']) ? config['requiredArtifacts'].map(String) : [];
  const [requiredText, setRequiredText] = useState(required.join(', '));
  useEffect(() => setRequiredText(required.join(', ')), [required.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <fieldset disabled={locked} className="space-y-4">
      {locked && <LockNote>{approvalLockMessage()}</LockNote>}
      <Section title={tr('whoApproves')}>
        <Select aria-label={tr('approvers')} value={mode} onChange={(e) => set('approvers', e.target.value === 'specific' ? [] : e.target.value === 'admins' ? 'project_admins' : 'starter')}>
          <option value="starter">{tr('thePersonWhoStartsThe')}</option>
          <option value="admins">{tr('organizationAdmins')}</option>
          <option value="specific">{tr('selectedPeople')}</option>
        </Select>
        {mode === 'specific' && (
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5">
            {(catalog?.members ?? []).map((m) => (
              <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-2">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-accent)]"
                  checked={selected.has(m.id)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(m.id);
                    else next.delete(m.id);
                    set('approvers', [...next]);
                  }}
                />
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                <span className="text-xs text-subtle">{m.email}</span>
              </label>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">{tr('everyoneMustAgree')}</span>
          <Switch checked={config['mode'] === 'all'} label={tr('everyoneMustApprove')} onChange={(v) => set('mode', v ? 'all' : undefined)} />
        </div>
      </Section>
      <Section title={tr('criteria')}>
        <Field label={tr('requestTitle')}>{(p) => <Input {...p} value={str(config['title'])} placeholder={tr('eGPlanApproval')} onChange={(e) => set('title', e.target.value || undefined)} />}</Field>
        <TemplateArea label={tr('acceptanceCriteria')} value={str(config['criteria'])} onChange={(v) => set('criteria', v)} nodeIds={nodeIds} rows={4} placeholder={tr('thePlanCoversRisksAnd')} />
        <Field label={tr('requiredArtifacts')} help={tr('artifactNamesCommaSeparatedThat')}>
          {(p) => (
            <Input
              {...p}
              value={requiredText}
              placeholder={tr('prdPlan')}
              onChange={(e) => setRequiredText(e.target.value)}
              onBlur={() =>
                set(
                  'requiredArtifacts',
                  requiredText
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                )
              }
            />
          )}
        </Field>
      </Section>
      <GateRulesSection config={config} set={set} catalog={catalog} />
      <Section title={tr('afterRejection')}>
        <Select aria-label={tr('afterRejection')} value={config['onReject'] === 'fail' ? 'fail' : 'route'} onChange={(e) => set('onReject', e.target.value)}>
          <option value="route">{tr('takeTheRejectedPathE')}</option>
          <option value="fail">{tr('endTheRunWithAn')}</option>
        </Select>
        <p className="text-xs text-muted">{tr('connectTheGateToThe')}</p>
      </Section>
    </fieldset>
  );
}

/**
 * v3 (PLAN §15.1 p.12): workflow-level rules of the gate. Org and project defaults (Ustawienia →
 * Gate rules) add to these; the gate passes only when the whole rules card is green.
 */
function GateRulesSection({ config, set, catalog }: Pick<FormProps, 'config' | 'set' | 'catalog'>) {
  const list = (key: string) =>
    Array.isArray(config[key])
      ? (config[key] as unknown[]).map(String)
      : typeof config[key] === 'string'
        ? String(config[key])
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
  const roles = new Set(list('requiredRoles'));
  const users = new Set(list('requiredUsers'));
  const checks = list('requiredChecks');
  const [checksText, setChecksText] = useState(checks.join(', '));
  useEffect(() => setChecksText(checks.join(', ')), [checks.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (key: string, current: Set<string>, id: string, on: boolean) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    set(key, next.size ? [...next] : undefined);
  };
  return (
    <Section title={tr('gateRules')}>
      <p className="text-xs text-muted">{tr('anAgentNeverReplacesHuman')}</p>
      <div className="space-y-1">
        <div className="text-sm font-medium">{tr('approvalRequiredFromAPerson')}</div>
        {ROLE_OPTIONS.filter((r) => r.value !== 'member').map((r) => (
          <label key={r.value} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-accent" checked={roles.has(r.value)} onChange={(e) => toggle('requiredRoles', roles, r.value, e.target.checked)} />
            {r.label}
          </label>
        ))}
      </div>
      <details className="rounded-lg border border-border p-2" open={users.size > 0}>
        <summary className="cursor-pointer text-sm font-medium">
          {tr('requiredPeople')}
          {users.size ? ` (${users.size})` : ''}
        </summary>
        <div className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
          {(catalog?.members ?? []).map((m) => (
            <label key={m.id} className="flex items-center gap-2 rounded-md px-1 py-1 text-sm">
              <input type="checkbox" className="size-4 accent-accent" checked={users.has(m.id)} onChange={(e) => toggle('requiredUsers', users, m.id, e.target.checked)} />
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
            </label>
          ))}
        </div>
      </details>
      <Field label={tr('requiredCiChecks')} help={tr('namesOfGithubChecksE')}>
        {(p) => (
          <Input
            {...p}
            value={checksText}
            placeholder={tr('buildTest')}
            onChange={(e) => setChecksText(e.target.value)}
            onBlur={() => {
              const next = [
                ...new Set(
                  checksText
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean),
                ),
              ];
              set('requiredChecks', next.length ? next : undefined);
            }}
          />
        )}
      </Field>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">
          {tr('independentReview')}
          <span className="block text-xs text-muted">{tr('thePersonWhoStartedThe')}</span>
        </span>
        <Switch checked={config['independentReview'] === true} label={tr('independentReview')} onChange={(v) => set('independentReview', v ? true : undefined)} />
      </div>
    </Section>
  );
}

function ConditionForm({ config, set }: FormProps) {
  return (
    <Section title={tr('expression')}>
      <Field label={tr('condition')} help="Np. task.priority in ['high', 'urgent'] && len(steps.review.result) > 0">
        {(p) => <Textarea {...p} rows={3} className="font-mono text-[13px]" value={str(config['expression'])} onChange={(e) => set('expression', e.target.value)} />}
      </Field>
      <div className="rounded-lg bg-surface-2 p-2.5 text-xs leading-relaxed text-muted">
        {rich('operatorsHelp', {
          operators: <code>== != &lt; &gt; &amp;&amp; || not in contains startsWith matches</code>,
          functions: <code>len lower upper exists empty</code>,
          yes: <b>{tr('yes')}</b>,
          no: <b>{tr('no')}</b>,
        })}
      </div>
    </Section>
  );
}

function ParamsEditor({ action, value, onChange, nodeIds }: { action: CatalogAction | undefined; value: JsonObject; onChange: (v: JsonObject) => void; nodeIds: string[] }) {
  const props = action?.params?.properties ?? {};
  const keys = Object.keys(props);
  const [raw, setRaw] = useState(() => JSON.stringify(value, null, 2));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setRaw(JSON.stringify(value, null, 2)), [JSON.stringify(value)]); // eslint-disable-line react-hooks/exhaustive-deps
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
                setError(tr('invalidJson', { message: (err as Error).message }));
              }
            }}
          />
        )}
      </Field>
      <VariablesHelp nodeIds={nodeIds} />
    </div>
  );
}

function ActionForm({ config, set, catalog, nodeIds }: FormProps) {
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

function HumanTaskForm({ config, set, catalog, nodeIds }: FormProps) {
  const assignee = config['assignee'];
  const value =
    assignee === 'starter' ? 'starter' : assignee && typeof assignee === 'object' && !Array.isArray(assignee) ? str((assignee as JsonObject)['id']) : typeof assignee === 'string' ? assignee : '';
  return (
    <Section title={tr('task')}>
      <Field label={tr('taskTitle')}>
        {(p) => <Input {...p} value={str(config['title'])} placeholder={tr('ship', { variable: '{{task.title}}' })} onChange={(e) => set('title', e.target.value)} />}
      </Field>
      <TemplateArea label={tr('instruction')} value={str(config['instruction'])} onChange={(v) => set('instruction', v)} nodeIds={nodeIds} rows={4} />
      <Field label={tr('assignTo')}>
        {(p) => (
          <Select {...p} value={value} onChange={(e) => set('assignee', e.target.value === '' ? undefined : e.target.value === 'starter' ? 'starter' : { kind: 'user', id: e.target.value })}>
            <option value="">{tr('nobody')}</option>
            <option value="starter">{tr('thePersonWhoStartsThe2')}</option>
            {(catalog?.members ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <p className="text-xs text-muted">{tr('theStepWaitsUntilThe')}</p>
    </Section>
  );
}

/** PLQ-561 (D57): the advisory decision point. Its options are its outgoing connections. */
function DecisionForm({ config, set, catalog, nodeIds }: FormProps) {
  const agents = catalog?.agents ?? [];
  const current = str(config['agentId']) || str(config['agentSlug']);
  const known = agents.find((a) => a.id === current || a.slug === current);
  return (
    <>
      <Section title={tr('decision.section')}>
        <TemplateArea label={tr('decision.question')} value={str(config['question'])} onChange={(v) => set('question', v || undefined)} nodeIds={nodeIds} rows={2} />
        <Field label={tr('decision.agent')} help={tr('decision.agentHelp')}>
          {(p) => (
            <Select
              {...p}
              value={known?.slug ?? ''}
              onChange={(e) => {
                set('agentSlug', e.target.value || undefined);
                set('agentId', undefined);
              }}
            >
              <option value="">{tr('decision.prevAgent')}</option>
              {agents.map((a) => (
                <option key={a.id} value={a.slug}>
                  {a.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <TemplateArea label={tr('decision.context')} value={str(config['context'])} onChange={(v) => set('context', v || undefined)} nodeIds={nodeIds} rows={3} />
      </Section>
      <Section title={tr('decision.options')}>
        <p className="text-xs leading-relaxed text-muted">{tr('decision.optionsHelp')}</p>
        <p className="text-xs leading-relaxed text-muted">{tr('decision.notAGate')}</p>
      </Section>
    </>
  );
}

function EndForm({ config, set }: FormProps) {
  return (
    <Section title={tr('end')}>
      <Field label={tr('runResult')}>
        {(p) => (
          <Select {...p} value={config['outcome'] === 'failed' ? 'failed' : 'succeeded'} onChange={(e) => set('outcome', e.target.value === 'failed' ? 'failed' : undefined)}>
            <option value="succeeded">{tr('success')}</option>
            <option value="failed">{tr('error')}</option>
          </Select>
        )}
      </Field>
      <Field label={tr('message')}>{(p) => <Input {...p} value={str(config['message'])} onChange={(e) => set('message', e.target.value || undefined)} />}</Field>
    </Section>
  );
}

interface FormProps {
  config: JsonObject;
  set: (key: string, value: Json | undefined) => void;
  catalog: Catalog | undefined;
  nodeIds: string[];
  /** approval settings are admin-only for this node */
  locked?: boolean;
}

const FORMS: Partial<Record<WorkflowNodeKind, (p: FormProps) => ReactNode>> = {
  agent: AgentForm,
  approval: ApprovalForm,
  condition: ConditionForm,
  action: ActionForm,
  human_task: HumanTaskForm,
  decision: DecisionForm,
  end: EndForm,
};

export function NodeConfigPanel({
  node,
  catalog,
  nodeIds,
  incomingCount,
  onChange,
  onDelete,
  onClose,
  readOnly,
  locked,
}: {
  node: HiveFlowNode;
  catalog: Catalog | undefined;
  nodeIds: string[];
  incomingCount: number;
  onChange: (patch: { label?: string; config?: JsonObject }) => void;
  onDelete: () => void;
  onClose: () => void;
  readOnly?: boolean;
  /** a saved approval gate edited by a non-admin: its settings and removal are locked */
  locked?: boolean;
}) {
  const meta = NODE_KIND_META[node.data.kind];
  const Icon = meta.icon;
  const config = node.data.config;
  // several set() calls in one handler build on each other (not on the stale render's config)
  let pending: JsonObject | null = null;
  const set = (key: string, value: Json | undefined) => {
    const next: JsonObject = { ...(pending ?? config) };
    if (value === undefined) delete next[key];
    else next[key] = value;
    pending = next;
    onChange({ config: next });
  };
  const Form = FORMS[node.data.kind];
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2.5 border-b border-border px-4 py-3">
        <span className={cn('grid size-8 place-items-center rounded-lg [&>svg]:size-4', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{meta.label}</div>
          <div className="truncate font-mono text-[11px] text-subtle">{node.id}</div>
        </div>
        {!readOnly && !locked && (
          <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label={tr('deleteNode')} title={tr('deleteNode')}>
            <Trash2 className="size-4" />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('closePanel')}>
          <X className="size-4" />
        </Button>
      </header>
      <fieldset disabled={readOnly} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 scrollbar-thin">
        {node.data.issues?.length ? (
          <ul className="space-y-1">
            {node.data.issues.map((i, k) => (
              <li key={k} className={cn('rounded-md px-2.5 py-1.5 text-xs', i.level === 'error' ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-warning')}>
                {i.message}
              </li>
            ))}
          </ul>
        ) : null}
        <Section title={tr('general')}>
          <Field label={tr('name')}>{(p) => <Input {...p} value={node.data.label} onChange={(e) => onChange({ label: e.target.value })} />}</Field>
        </Section>
        {Form ? (
          <Form config={config} set={set} catalog={catalog} nodeIds={nodeIds.filter((id) => id !== node.id)} locked={!!locked} />
        ) : (
          <p className="text-sm text-muted">{tr('thisNodeHasNoSettings', { description: meta.description })}</p>
        )}
        {incomingCount > 1 && (
          <Section title={tr('joiningPaths')}>
            <Select aria-label={tr('joiningPaths')} value={config['join'] === 'any' ? 'any' : 'all'} onChange={(e) => set('join', e.target.value === 'any' ? 'any' : undefined)}>
              <option value="all">{tr('waitForAllActivePaths')}</option>
              <option value="any">{tr('startAfterTheFirstPath')}</option>
            </Select>
          </Section>
        )}
      </fieldset>
    </div>
  );
}

export function EdgeConfigPanel({
  edge,
  sourceKind,
  onChange,
  onDelete,
  onClose,
  readOnly,
  locked,
}: {
  edge: HiveFlowEdge;
  sourceKind: WorkflowNodeKind | undefined;
  onChange: (patch: { condition?: string; customLabel?: string }) => void;
  onDelete: () => void;
  onClose: () => void;
  readOnly?: boolean;
  /** a decision path of a saved gate, edited by a non-admin */
  locked?: boolean;
}) {
  const condition = edge.data?.condition ?? '';
  const kind = edgeKind({ condition }, sourceKind);
  const presets: { value: string; label: string }[] =
    sourceKind === 'approval'
      ? [
          { value: 'approve', label: tr('approved') },
          { value: 'reject', label: tr('rejected') },
        ]
      : sourceKind === 'condition'
        ? [
            { value: 'true', label: tr('yes') },
            { value: 'false', label: tr('no') },
          ]
        : [{ value: '', label: tr('always') }];
  presets.push({ value: 'else', label: tr('otherwiseWhenNoOtherMatches') });
  const isPreset = presets.some((p) => p.value === condition) || (condition === '' && sourceKind !== 'condition');
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{tr('connection')}</div>
          <div className="truncate font-mono text-[11px] text-subtle">
            {edge.source} → {edge.target}
          </div>
        </div>
        {!readOnly && !locked && (
          <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label={tr('deleteConnection')}>
            <Trash2 className="size-4" />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('closePanel')}>
          <X className="size-4" />
        </Button>
      </header>
      <fieldset disabled={readOnly || locked} className="space-y-4 overflow-y-auto p-4">
        {locked && <LockNote>{approvalLockMessage()}</LockNote>}
        {sourceKind === 'decision' ? (
          <Section title={tr('decision.optionEdge')}>
            <p className="text-xs leading-relaxed text-muted">{tr('decision.optionEdgeHelp')}</p>
            <Field label={tr('decision.optionName')}>{(p) => <Input {...p} value={edge.data?.customLabel ?? ''} onChange={(e) => onChange({ customLabel: e.target.value })} />}</Field>
          </Section>
        ) : (
          <>
            <Section title={tr('whenToGoOn')}>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => (
                  <Button
                    key={p.value || 'always'}
                    size="sm"
                    variant={condition === p.value || (p.value === 'approve' && kind === 'approve' && condition === '') ? 'primary' : 'outline'}
                    onClick={() => onChange({ condition: p.value })}
                  >
                    {p.label}
                  </Button>
                ))}
                <Button size="sm" variant={!isPreset ? 'primary' : 'outline'} onClick={() => onChange({ condition: isPreset ? 'context.x == 1' : condition })}>
                  {tr('expression2')}
                </Button>
              </div>
              {!isPreset && (
                <Field label={tr('expression')} help={tr('availableOutputDecisionResultComment')}>
                  {(p) => <Input {...p} className="font-mono text-[13px]" value={condition} onChange={(e) => onChange({ condition: e.target.value })} />}
                </Field>
              )}
            </Section>
            <Section title={tr('label')}>
              <Field label={tr('customLabel')} help={tr('byDefaultItFollowsFrom')}>
                {(p) => <Input {...p} value={edge.data?.customLabel ?? ''} onChange={(e) => onChange({ customLabel: e.target.value })} />}
              </Field>
            </Section>
          </>
        )}
      </fieldset>
    </div>
  );
}
