import { useEffect, useId, useMemo, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Pencil, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import { effectiveEgress, parseEgressEntry, type EgressOrgPolicy, type EgressProjectOverride, type EgressProjectPolicy, type EgressSettingsResponse, type Id } from '@hive/contracts';
import { api, ProjectOverrideRow, useServerCapability, useSession, type ProjectSlotProps } from '@/shell';
import { Badge, Button, Card, CardHeader, Disclosure, Field, Input, Select, Spinner, Switch, toast } from '@/ui';
import { egressMessages } from './egress.messages';
import { networkMessages } from './network.messages';
import { relativeTime } from './format';

/**
 * PLQ-555 (D53) Settings → Agent network: the org's egress allowlist (admins), the default list
 * Hive5 Core adds, and the project overrides that narrow or extend it. The combination rule is
 * `effectiveEgress` in `@hive/contracts`; this panel shows its result per project.
 */

export const egressKeys = { settings: (orgId: Id) => ['agents', 'egress', orgId] as const };

export function useEgressSettings() {
  const { org } = useSession();
  const supported = useServerCapability('egress-allowlist') !== false;
  return {
    supported,
    query: useQuery({ queryKey: egressKeys.settings(org.id), enabled: supported, queryFn: () => api.get<EgressSettingsResponse>('/api/agents/egress') }),
  };
}

function useInvalidate() {
  const qc = useQueryClient();
  const { org } = useSession();
  return () => void qc.invalidateQueries({ queryKey: egressKeys.settings(org.id) });
}

/** Chips of domain entries, each with a remove button when `onRemove` is given. */
export function EntryChips({ entries, onRemove, empty }: { entries: readonly string[]; onRemove?: (entry: string) => void; empty?: string }) {
  const { t } = egressMessages.useT();
  if (!entries.length) return empty ? <p className="text-sm text-muted">{empty}</p> : null;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {entries.map((e) => (
        <li key={e} className="inline-flex min-w-0 items-center gap-1 rounded-md bg-surface-2 py-0.5 pr-0.5 pl-2 font-mono text-xs text-fg ring-1 ring-border/70 ring-inset">
          <span className="[overflow-wrap:anywhere]">{e}</span>
          {onRemove ? (
            <button
              type="button"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-3 hover:text-fg focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:size-10"
              aria-label={t('removeEntry', { entry: e })}
              onClick={() => onRemove(e)}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : (
            <span className="pr-1.5" />
          )}
        </li>
      ))}
    </ul>
  );
}

/** An input that adds one validated entry (`parseEgressEntry`) to a list. */
export function EntryAdder({
  label,
  help,
  entries,
  onAdd,
  suggestions,
  disabled,
  nested,
}: {
  label: string;
  help?: string;
  entries: readonly string[];
  onAdd: (entry: string) => void;
  suggestions?: readonly string[];
  disabled?: boolean;
  /** inside another form (the agent form, PLQ-562): no form of its own, Enter adds without submitting the outer one */
  nested?: boolean;
}) {
  const { t } = egressMessages.useT();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const listId = `${useId()}-suggest`;
  const submit = (e: FormEvent | KeyboardEvent | MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = parseEgressEntry(value);
    if (!r.ok) return setError(r.error);
    if (entries.includes(r.entry)) return setError(t('duplicate'));
    onAdd(r.entry);
    setValue('');
    setError(null);
  };
  const Wrapper = nested ? 'div' : 'form';
  return (
    <Wrapper {...(nested ? {} : { onSubmit: submit })} className="space-y-2">
      <Field label={label} {...(help ? { help } : {})} {...(error ? { error } : {})}>
        {(p) => (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              {...p}
              value={value}
              disabled={disabled}
              placeholder={t('addPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              className="font-mono sm:flex-1"
              {...(suggestions?.length ? { list: listId } : {})}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              {...(nested ? { onKeyDown: (e: KeyboardEvent) => e.key === 'Enter' && submit(e) } : {})}
            />
            <Button
              type={nested ? 'button' : 'submit'}
              variant="secondary"
              icon={<Plus className="size-4" />}
              disabled={disabled || !value.trim()}
              {...(nested ? { onClick: (e: MouseEvent) => submit(e) } : {})}
            >
              {t('add')}
            </Button>
          </div>
        )}
      </Field>
      {suggestions?.length ? (
        <datalist id={listId}>
          {suggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      ) : null}
    </Wrapper>
  );
}

function SwitchRow({ label, help, checked, onChange, disabled }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex min-h-10 items-start justify-between gap-3">
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-medium text-fg">{label}</p>
        {help && <p className="text-xs text-muted">{help}</p>}
      </div>
      <div className="flex min-h-10 items-center">
        <Switch checked={checked} onChange={onChange} label={label} {...(disabled ? { disabled } : {})} />
      </div>
    </div>
  );
}

function OrgCard({ data }: { data: EgressSettingsResponse }) {
  const { t } = egressMessages.useT();
  const invalidate = useInvalidate();
  const [draft, setDraft] = useState<EgressOrgPolicy>(data.org);
  useEffect(() => setDraft(data.org), [data.org]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.org);
  const save = useMutation({
    mutationFn: (org: EgressOrgPolicy) => api.put<{ org: EgressOrgPolicy }>('/api/agents/egress', org),
    onSuccess: () => {
      toast.success(t('saved'));
      invalidate();
    },
    onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }),
  });
  const ro = !data.canManage || save.isPending;
  return (
    <Card>
      <CardHeader
        title={t('title')}
        description={t('description')}
        actions={<Badge tone={data.org.enforced ? 'success' : 'neutral'}>{data.org.enforced ? t('state.restricted') : t('state.open')}</Badge>}
      />
      <div className="space-y-4 px-4 pb-4">
        {!data.canManage && <p className="text-sm text-muted">{t('adminOnly')}</p>}
        <SwitchRow label={t('enforce')} help={t('enforceHelp')} checked={draft.enforced} disabled={ro} onChange={(enforced) => setDraft({ ...draft, enforced })} />
        {draft.enforced && (
          <p className="flex gap-2 text-xs text-muted">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{t(data.updatedAt === null && !dirty ? 'enforceWarningDefault' : 'enforceWarning')}</span>
          </p>
        )}
        <SwitchRow label={t('includeDefaults')} help={t('includeDefaultsHelp')} checked={draft.includeDefaults} disabled={ro} onChange={(includeDefaults) => setDraft({ ...draft, includeDefaults })} />
        <div className="space-y-2">
          <EntryAdder label={t('ownEntries')} help={t('ownEntriesHelp')} entries={draft.allow} disabled={ro} onAdd={(e) => setDraft({ ...draft, allow: [...draft.allow, e] })} />
          <EntryChips entries={draft.allow} empty={t('noEntries')} {...(ro ? {} : { onRemove: (e: string) => setDraft({ ...draft, allow: draft.allow.filter((x) => x !== e) }) })} />
        </div>
        <AgentPermissions draft={draft} disabled={ro} onChange={setDraft} />
        <div className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted">{data.updatedAt ? t('updated', { when: relativeTime(data.updatedAt) }) : ''}</p>
          {data.canManage && (
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setDraft(data.org)}>
                {t('reset')}
              </Button>
              {/* PLQ-560: the unsaved default can be saved as it is, which makes it binding */}
              <Button variant="primary" loading={save.isPending} disabled={!dirty && data.updatedAt !== null} onClick={() => save.mutate(draft)}>
                {t('save')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

/** PLQ-562: what an agent's own "Network access" may widen (both off by default). */
function AgentPermissions({ draft, disabled, onChange }: { draft: EgressOrgPolicy; disabled: boolean; onChange: (p: EgressOrgPolicy) => void }) {
  const { t } = networkMessages.useT();
  if (useServerCapability('agent-network') === false) return null;
  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="space-y-0.5">
        <p className="text-sm font-medium text-fg">{t('permsTitle')}</p>
        <p className="text-xs text-muted">{t('permsHelp')}</p>
      </div>
      <SwitchRow label={t('permExtra')} help={t('permExtraHelp')} checked={draft.agentExtraDomains} disabled={disabled} onChange={(agentExtraDomains) => onChange({ ...draft, agentExtraDomains })} />
      <SwitchRow label={t('permFull')} help={t('permFullHelp')} checked={draft.agentFullAccess} disabled={disabled} onChange={(agentFullAccess) => onChange({ ...draft, agentFullAccess })} />
    </div>
  );
}

function DefaultsCard({ data }: { data: EgressSettingsResponse }) {
  const { t } = egressMessages.useT();
  return (
    <Card>
      <CardHeader title={t('defaultsTitle')} description={t('defaultsHelp')} actions={!data.org.includeDefaults ? <Badge tone="neutral">{t('defaultsOff')}</Badge> : undefined} />
      <div className="space-y-1 px-4 pb-4">
        {data.defaults.map((g) => (
          <Disclosure key={g.id} title={t(`group.${g.id}`)} trailing={<Badge tone="neutral">{t('entries', { count: g.domains.length })}</Badge>}>
            <EntryChips entries={g.domains} />
          </Disclosure>
        ))}
      </div>
    </Card>
  );
}

const EMPTY_PROJECT: EgressProjectPolicy = { enforce: false, add: [], remove: [] };

function ProjectEditor({ data, projectId, initial, onClose }: { data: EgressSettingsResponse; projectId: Id; initial: EgressProjectPolicy; onClose: () => void }) {
  const { t } = egressMessages.useT();
  const invalidate = useInvalidate();
  const [draft, setDraft] = useState<EgressProjectPolicy>(initial);
  const base = useMemo(() => effectiveEgress({ ...data.org, enforced: true }, null).entries, [data.org]);
  const eff = effectiveEgress(data.org, draft);
  const save = useMutation({
    mutationFn: (policy: EgressProjectPolicy) => api.put<{ project: EgressProjectOverride }>(`/api/agents/egress/projects/${projectId}`, policy),
    onSuccess: () => {
      toast.success(t('savedProject'));
      invalidate();
      onClose();
    },
    onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }),
  });
  const busy = save.isPending;
  return (
    <div className="space-y-4 rounded-md border border-border bg-surface-2 p-3">
      {data.org.enforced ? (
        <p className="text-sm text-muted">{t('projectEnforceOrg')}</p>
      ) : (
        <SwitchRow label={t('projectEnforce')} checked={draft.enforce} disabled={busy} onChange={(enforce) => setDraft({ ...draft, enforce })} />
      )}
      <div className="space-y-2">
        <EntryAdder label={t('projectAdd')} entries={[...draft.add, ...draft.remove]} disabled={busy} onAdd={(e) => setDraft({ ...draft, add: [...draft.add, e] })} />
        <EntryChips entries={draft.add} onRemove={(e) => setDraft({ ...draft, add: draft.add.filter((x) => x !== e) })} />
      </div>
      <div className="space-y-2">
        <EntryAdder
          label={t('projectRemove')}
          help={t('projectRemoveHelp')}
          entries={[...draft.add, ...draft.remove]}
          suggestions={base.filter((e) => !draft.remove.includes(e))}
          disabled={busy}
          onAdd={(e) => setDraft({ ...draft, remove: [...draft.remove, e] })}
        />
        <EntryChips entries={draft.remove} onRemove={(e) => setDraft({ ...draft, remove: draft.remove.filter((x) => x !== e) })} />
        {eff.unmatchedRemovals.length > 0 && (
          <p className="flex gap-2 text-xs [overflow-wrap:anywhere] text-muted">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{t('unmatched', { entries: eff.unmatchedRemovals.join(', ') })}</span>
          </p>
        )}
      </div>
      <EffectiveList data={data} policy={draft} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button variant="primary" loading={busy} onClick={() => save.mutate(draft)}>
          {t('save')}
        </Button>
      </div>
    </div>
  );
}

function EffectiveList({ data, policy }: { data: EgressSettingsResponse; policy: EgressProjectPolicy }) {
  const { t } = egressMessages.useT();
  const eff = effectiveEgress(data.org, policy);
  if (!eff.restricted) return <p className="text-xs text-muted">{t('effectiveOff')}</p>;
  return (
    <Disclosure title={t('effectiveTitle')} trailing={<Badge tone="neutral">{t('entries', { count: eff.entries.length })}</Badge>}>
      <EntryChips entries={eff.entries} />
    </Disclosure>
  );
}

function ProjectRow({ data, override, onEdit }: { data: EgressSettingsResponse; override: EgressProjectOverride; onEdit: () => void }) {
  const { t } = egressMessages.useT();
  const invalidate = useInvalidate();
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/agents/egress/projects/${override.projectId}`),
    onSuccess: () => {
      toast.success(t('removedProject'));
      invalidate();
    },
    onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }),
  });
  const p = override.policy;
  return (
    <li className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-start">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium [overflow-wrap:anywhere] text-fg">{override.projectName}</p>
        <div className="flex flex-wrap gap-1">
          {p.enforce && !data.org.enforced && <Badge tone="success">{t('summary.enforce')}</Badge>}
          {p.add.length > 0 && <Badge tone="neutral">{t('summary.added', { count: p.add.length })}</Badge>}
          {p.remove.length > 0 && <Badge tone="neutral">{t('summary.removed', { count: p.remove.length })}</Badge>}
        </div>
      </div>
      {data.canManage && (
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={onEdit}>
            {t('edit')}
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} loading={remove.isPending} onClick={() => remove.mutate()}>
            {t('delete')}
          </Button>
        </div>
      )}
    </li>
  );
}

function ProjectsCard({ data }: { data: EgressSettingsResponse }) {
  const { t } = egressMessages.useT();
  const { projects } = useSession();
  const [editing, setEditing] = useState<Id | null>(null);
  const [picked, setPicked] = useState('');
  const withOverride = new Set(data.projects.map((p) => p.projectId));
  const free = projects.filter((p) => !withOverride.has(p.id));
  const newProject = editing && !withOverride.has(editing) ? editing : null;
  return (
    <Card>
      <CardHeader title={t('projectsTitle')} description={t('projectsHelp')} />
      <div className="space-y-3 px-4 pb-4">
        {data.projects.length === 0 && !newProject && <p className="text-sm text-muted">{t('noOverrides')}</p>}
        {data.projects.length > 0 && (
          <ul className="divide-y divide-border">
            {data.projects.map((o) =>
              editing === o.projectId ? (
                <li key={o.projectId} className="space-y-2 py-3">
                  <p className="text-sm font-medium text-fg">{o.projectName}</p>
                  <ProjectEditor data={data} projectId={o.projectId} initial={o.policy} onClose={() => setEditing(null)} />
                </li>
              ) : (
                <ProjectRow key={o.projectId} data={data} override={o} onEdit={() => setEditing(o.projectId)} />
              ),
            )}
          </ul>
        )}
        {newProject && (
          <div className="space-y-2">
            <p className="text-sm font-medium text-fg">{projects.find((p) => p.id === newProject)?.name}</p>
            <ProjectEditor data={data} projectId={newProject} initial={EMPTY_PROJECT} onClose={() => setEditing(null)} />
          </div>
        )}
        {data.canManage && !newProject && (
          <Field label={t('addOverride')} {...(free.length === 0 ? { help: t('noProjectsLeft') } : {})}>
            {(p) => (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Select {...p} value={picked} disabled={free.length === 0} onChange={(e) => setPicked(e.target.value)} className="sm:flex-1">
                  <option value="">{t('pickProject')}</option>
                  {free.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </Select>
                <Button
                  variant="secondary"
                  icon={<Plus className="size-4" />}
                  disabled={!picked}
                  onClick={() => {
                    setEditing(picked as Id);
                    setPicked('');
                  }}
                >
                  {t('add')}
                </Button>
              </div>
            )}
          </Field>
        )}
      </div>
    </Card>
  );
}

/** Settings → Agent network */
export function AgentNetworkPanel() {
  const { t } = egressMessages.useT();
  const { supported, query } = useEgressSettings();
  if (!supported)
    return (
      <Card>
        <CardHeader title={t('title')} description={t('unsupported')} />
      </Card>
    );
  if (query.isLoading) return <Spinner />;
  const data = query.data;
  if (!data)
    return (
      <Card>
        <CardHeader title={t('title')} description={t('loadFailed')} />
      </Card>
    );
  return (
    <div className="space-y-4">
      <OrgCard data={data} />
      <DefaultsCard data={data} />
      <ProjectsCard data={data} />
    </div>
  );
}

/** PLQ-602 `project.settings`: the project's network override, read only, with a link to Settings → Agent network. */
export function ProjectNetworkSummary({ projectId }: ProjectSlotProps) {
  const { t } = egressMessages.useT();
  const { supported, query } = useEgressSettings();
  if (!supported) return null;
  const data = query.data;
  const override = data?.projects.find((p) => p.projectId === projectId) ?? null;
  const eff = data ? effectiveEgress(data.org, override?.policy ?? null) : null;
  const p = override?.policy;
  return (
    <ProjectOverrideRow icon={Globe} title={t('panel')} tab="agents-network" state={query.isLoading ? 'loading' : data ? 'ready' : 'error'}>
      <div className="flex flex-wrap items-center gap-1">
        {eff && <Badge tone="neutral">{eff.restricted ? t('state.restricted') : t('state.open')}</Badge>}
        {p?.enforce && !data?.org.enforced && <Badge tone="success">{t('summary.enforce')}</Badge>}
        {p && p.add.length > 0 && <Badge tone="neutral">{t('summary.added', { count: p.add.length })}</Badge>}
        {p && p.remove.length > 0 && <Badge tone="neutral">{t('summary.removed', { count: p.remove.length })}</Badge>}
        {!override && <span className="text-xs text-muted">{t('projectNoOverride')}</span>}
      </div>
    </ProjectOverrideRow>
  );
}
