import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Bot, Check, Laptop, Plug, Search, Sparkles, Trash2 } from 'lucide-react';
import {
  AGENT_INVOCATION_MODES,
  DEFAULT_AGENT_GUARDS,
  DEFAULT_AGENT_NETWORK,
  DEFAULT_AGENT_INVOCATION_POLICY,
  type AgentGuardSettings,
  type AgentInvocationMode,
  type AgentInvocationPolicy,
  type OrgMembersResponse,
} from '@hive/contracts';
import { api, coreKeys, lazyRecord, useLeaveGuard, useSession } from '@/shell';
import { Avatar, Badge, cn, ConfirmDialog, DEFAULT_MASCOT, EmptyState, Field, FormHeader, Input, ListSection, Select, SettingsWell, Spinner, Switch, Textarea, toast } from '@/ui';
import { useAgent, useAgentOptions, useDeleteAgent, useRunnerDevices, useSaveAgent } from './api';
import { AgentAvatar, ChipsInput } from './components';
import { NetworkAccessField } from './network';
import { PlanFirstSwitch, providerPlanSupport } from './plan-first';
import { ProviderModelFields } from './ProviderFields';
import { ReviewModelField } from './ReviewModelField';
import { AVATAR_SUGGESTIONS, INVOCATION_MODE_LABEL, PERMISSIONS } from './format';
import type { AgentDetails, AgentFormValues, PickerOption } from './types';
import { formMessages } from './form.messages';

const { t: tr, rich } = formMessages;

const traitSuggestions = () => tr('traitSuggestions').split(', ');

export function defaultValues(agent?: AgentDetails | null): AgentFormValues {
  return {
    name: agent?.name ?? '',
    avatar: agent?.avatar ?? '🤖',
    role: agent?.role ?? '',
    description: agent?.description ?? '',
    persona: agent?.persona ?? '',
    traits: agent?.traits ?? [],
    instructions: agent?.instructions ?? '',
    model: agent?.model ?? 'sonnet',
    provider: agent?.provider ?? 'claude',
    skills: agent?.skills ?? [],
    apps: agent?.apps ?? [],
    permissions: agent?.permissions ?? 'ask_first',
    knowledgeScope: agent?.knowledgeScope ?? { kind: 'org' },
    // D60 (d1, PLQ-577): an agent names no device; a pre-D60 pin is cleared on save
    runnerTarget: 'my-device',
    invocationPolicy: agent?.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY,
    guards: agent?.guards ?? DEFAULT_AGENT_GUARDS,
    planFirst: agent?.planFirst ?? false,
    reviewModels: agent?.reviewModels?.length ? agent.reviewModels : null,
    network: agent?.network ?? DEFAULT_AGENT_NETWORK,
  };
}

const INVOCATION_HELP: Readonly<Record<AgentInvocationMode, string>> = lazyRecord(AGENT_INVOCATION_MODES, (m) => tr(`invocation.${m}`));

/** PLAN §15.1 p.3c: "who may call me" with the allowlist picker. */
export function InvocationPolicyField({ value, onChange, ownerId }: { value: AgentInvocationPolicy; onChange: (v: AgentInvocationPolicy) => void; ownerId: string | null }) {
  const { org } = useSession();
  const members = useQuery({
    queryKey: coreKeys.members(org.id),
    enabled: value.mode === 'allowlist',
    staleTime: 60_000,
    queryFn: () => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`),
  });
  const selected = new Set(value.allowlist);
  const toggle = (id: string) => onChange({ ...value, allowlist: selected.has(id) ? value.allowlist.filter((x) => x !== id) : [...value.allowlist, id] });
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-sm font-medium">{tr('invocation.legend')}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {AGENT_INVOCATION_MODES.map((mode) => (
          <label
            key={mode}
            className={cn(
              'flex cursor-pointer flex-col gap-1 rounded-lg border p-3 transition-colors',
              value.mode === mode ? 'border-accent bg-surface ring-1 ring-accent/40' : 'border-border-faint bg-surface hover:border-border',
            )}
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <input type="radio" name="invocation" value={mode} checked={value.mode === mode} onChange={() => onChange({ ...value, mode })} className="accent-[var(--color-accent)]" />
              {INVOCATION_MODE_LABEL[mode]}
            </span>
            <span className="text-xs text-muted">{INVOCATION_HELP[mode]}</span>
          </label>
        ))}
      </div>
      {value.mode === 'allowlist' && (
        <div className="rounded-lg border border-border-faint bg-surface p-2">
          {members.isLoading ? (
            <Spinner />
          ) : (
            <ul className="max-h-56 space-y-0.5 overflow-y-auto scrollbar-thin" aria-label={tr('invocation.people')}>
              {(members.data?.members ?? [])
                .filter((m) => m.userId !== ownerId)
                .map((m) => (
                  <li key={m.userId}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-hover">
                      <input type="checkbox" checked={selected.has(m.userId)} onChange={() => toggle(m.userId)} className="accent-[var(--color-accent)]" />
                      <Avatar name={m.user.name || m.user.email} src={m.user.avatarUrl} size="xs" />
                      <span className="min-w-0 flex-1 truncate">{m.user.name || m.user.email}</span>
                    </label>
                  </li>
                ))}
            </ul>
          )}
          {value.allowlist.length === 0 && !members.isLoading && <p className="px-2 pt-1 text-xs text-muted">{tr('invocation.nobodyPicked')}</p>}
        </div>
      )}
      <p className="text-xs text-muted">{rich('invocation.commands', { stop: <code>!stop</code>, reset: <code>!reset</code>, off: <code>!off</code>, on: <code>!on</code> })}</p>
    </fieldset>
  );
}

/** PLAN §15.1 p.4: guard hooks. */
export function GuardsField({ value, onChange }: { value: AgentGuardSettings; onChange: (v: AgentGuardSettings) => void }) {
  const row = (label: string, help: string, control: ReactNode) => (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted">{help}</p>
      </div>
      {control}
    </div>
  );
  return (
    <div className="space-y-3">
      {row(
        tr('guards.todo'),
        tr('guards.todoHelp'),
        <div className="flex items-center gap-2">
          {value.todoContinuation.enabled && (
            <Select
              value={String(value.todoContinuation.maxPerPrompt)}
              onChange={(e) => onChange({ ...value, todoContinuation: { ...value.todoContinuation, maxPerPrompt: Number(e.target.value) } })}
              className="w-auto"
              aria-label={tr('guards.todoTimes')}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {tr('guards.max', { n })}
                </option>
              ))}
            </Select>
          )}
          <Switch
            label={tr('guards.todo')}
            checked={value.todoContinuation.enabled}
            onChange={(on) => onChange({ ...value, todoContinuation: { enabled: on, maxPerPrompt: value.todoContinuation.maxPerPrompt || 3 } })}
          />
        </div>,
      )}
      {row(tr('guards.reply'), tr('guards.replyHelp'), <Switch label={tr('guards.reply')} checked={value.replyGuard} onChange={(on) => onChange({ ...value, replyGuard: on })} />)}
      {row(
        tr('guards.reinject'),
        tr('guards.reinjectHelp'),
        <Switch label={tr('guards.reinject')} checked={value.reinjectAfterCompact} onChange={(on) => onChange({ ...value, reinjectAfterCompact: on })} />,
      )}
    </div>
  );
}

/** one part of the agent form: a flat section with its fields in the faint well (D69); the form's one primary lives in the header (D63) */
function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <ListSection title={title} description={description}>
      <SettingsWell>{children}</SettingsWell>
    </ListSection>
  );
}

/** Searchable multi-select of skills / apps. Items that are not installed can't be picked. */
export function Picker({
  options,
  value,
  onChange,
  icon,
  emptyText,
  kindLabel,
}: {
  options: PickerOption[];
  value: string[];
  onChange: (v: string[]) => void;
  icon: ReactNode;
  emptyText: string;
  kindLabel: string;
}) {
  const [query, setQuery] = useState('');
  const selected = new Set(value);
  const q = query.trim().toLowerCase();
  const list = options.filter((o) => !q || o.name.toLowerCase().includes(q) || o.slug.includes(q) || o.description.toLowerCase().includes(q));
  const unknown = value.filter((slug) => !options.some((o) => o.slug === slug));
  const toggle = (slug: string) => onChange(selected.has(slug) ? value.filter((s) => s !== slug) : [...value, slug]);
  if (options.length === 0 && unknown.length === 0) return <p className="text-sm text-muted">{emptyText}</p>;
  return (
    <div className="space-y-2">
      {options.length > 6 && (
        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-subtle" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr('picker.search', { kind: kindLabel })}
            className="pl-9"
            aria-label={tr('picker.search', { kind: kindLabel })}
          />
        </div>
      )}
      <ul className="grid gap-2 sm:grid-cols-2">
        {list.map((o) => {
          const on = selected.has(o.slug);
          const disabled = !o.installed && !on;
          return (
            <li key={o.slug}>
              <button
                type="button"
                aria-pressed={on}
                disabled={disabled}
                onClick={() => toggle(o.slug)}
                className={cn(
                  'flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors',
                  on ? 'border-accent bg-surface ring-1 ring-accent/40' : 'border-border-faint bg-surface hover:border-border',
                  disabled && 'cursor-not-allowed opacity-60 hover:border-border-faint',
                )}
              >
                <span className={cn('mt-0.5 grid size-5 shrink-0 place-items-center rounded border', on ? 'border-accent bg-accent text-accent-fg' : 'border-border')}>
                  {on && <Check className="size-3.5" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <span className="text-muted [&>svg]:size-4">{icon}</span>
                    <span className="truncate">{o.name}</span>
                  </span>
                  {o.description && <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{o.description}</span>}
                  {!o.installed && <Badge className="mt-1">{tr('picker.install')}</Badge>}
                </span>
              </button>
            </li>
          );
        })}
        {unknown.map((slug) => (
          <li key={slug}>
            <button type="button" onClick={() => toggle(slug)} className="flex w-full items-center gap-3 rounded-lg border border-border-faint bg-surface p-3 text-left text-sm">
              <span className="grid size-5 place-items-center rounded border border-accent bg-accent text-accent-fg">
                <Check className="size-3.5" />
              </span>
              <span className="flex-1">
                {slug} <span className="text-xs text-danger">{tr('picker.unavailable')}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "Permissions": what the agent may change without asking (shared by the form and the setup checklist). */
export function PermissionsField({ value, onChange }: { value: AgentFormValues['permissions']; onChange: (v: AgentFormValues['permissions']) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-sm font-medium">{tr('permissions.legend')}</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {(Object.keys(PERMISSIONS) as AgentFormValues['permissions'][]).map((mode) => (
          <label
            key={mode}
            className={cn(
              'flex cursor-pointer flex-col gap-1 rounded-lg border p-3 transition-colors',
              value === mode ? 'border-accent bg-surface ring-1 ring-accent/40' : 'border-border-faint bg-surface hover:border-border',
            )}
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <input type="radio" name="permissions" value={mode} checked={value === mode} onChange={() => onChange(mode)} className="accent-[var(--color-accent)]" />
              {PERMISSIONS[mode].label}
            </span>
            <span className="text-xs text-muted">{PERMISSIONS[mode].description}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * "Knowledge scope" + "Where it runs" (shared by the form and the setup checklist).
 *
 * D60 (d1, PLQ-577): an agent is shared by the team (D9) and runs on a device of the person who
 * pays for the run, so it no longer names a device. The runner choice (`resolveRunRunner`) does not
 * take agent requirements yet (a repository, a sandbox, an OS), so this is information, not a
 * setting; a stored device or `server` from before D60 is shown as such and cleared on save
 * (`defaultValues` saves `my-device`).
 */
export function WhereFields({
  knowledgeScope,
  storedRunner,
  onChange,
}: {
  knowledgeScope: AgentFormValues['knowledgeScope'];
  /** the agent's stored `runnerTarget` before this edit (a pre-D60 pin is shown until saved) */
  storedRunner?: string | null | undefined;
  onChange: (patch: Partial<Pick<AgentFormValues, 'knowledgeScope'>>) => void;
}) {
  const { projects } = useSession();
  const devices = useRunnerDevices();
  const legacy = storedRunner && storedRunner !== 'my-device' ? storedRunner : null;
  const legacyName = legacy?.startsWith('device:') ? (devices.data ?? []).find((d) => `device:${d.id}` === legacy)?.name : null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={tr('where.scope')} help={tr('where.scopeHelp')}>
        {(p) => (
          <Select
            {...p}
            value={knowledgeScope.kind === 'project' ? knowledgeScope.projectId : 'org'}
            onChange={(e) => onChange({ knowledgeScope: e.target.value === 'org' ? { kind: 'org' } : { kind: 'project', projectId: e.target.value } })}
          >
            <option value="org">{tr('where.org')}</option>
            {projects.map((pr) => (
              <option key={pr.id} value={pr.id}>
                {tr('where.project', { name: pr.name })}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="space-y-1.5" data-testid="agent-runs-on">
        <p className="text-sm font-medium">{tr('where.runs')}</p>
        <p className="flex items-start gap-2 rounded-lg border border-border-faint bg-surface px-3 py-2 text-sm">
          <Laptop className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
          <span>{tr('where.payerDevice')}</span>
        </p>
        <p className="text-xs text-muted">{tr('where.payerDeviceHelp')}</p>
        {legacy && (
          <p className="text-xs text-muted" data-testid="agent-legacy-runner">
            {legacy === 'server' ? tr('where.legacyServer') : tr('where.legacyDevice', { name: legacyName ?? tr('where.unknownDevice') })}
          </p>
        )}
      </div>
    </div>
  );
}

/** What the page header needs to draw the form's actions (D63: they live in the header, not under the form). */
export interface AgentFormStatus {
  dirty: boolean;
  pending: boolean;
}

export function AgentForm({
  id,
  agent,
  initial,
  onSaved,
  onStatus,
}: {
  /** the form's id: the header's primary button submits it with `form={id}` */
  id: string;
  agent?: AgentDetails | null;
  /** pre-filled values for a new agent (e.g. from a template) */ initial?: AgentFormValues;
  onSaved: (a: AgentDetails) => void;
  onStatus: (status: AgentFormStatus) => void;
}) {
  const { user } = useSession();
  const options = useAgentOptions();
  const save = useSaveAgent(agent?.id);
  const [baseline, setBaseline] = useState<AgentFormValues>(() => (agent ? defaultValues(agent) : (initial ?? defaultValues())));
  const [v, setV] = useState<AgentFormValues>(baseline);
  const [nameError, setNameError] = useState<string | null>(null);
  // reset only when switching agents (status updates refetch the agent and must not wipe edits)
  useEffect(() => {
    const next = agent ? defaultValues(agent) : (initial ?? defaultValues());
    setBaseline(next);
    setV(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent?.id]);
  const dirty = JSON.stringify(v) !== JSON.stringify(baseline);
  useEffect(() => onStatus({ dirty, pending: save.isPending }), [onStatus, dirty, save.isPending]);
  const set = <K extends keyof AgentFormValues>(key: K, value: AgentFormValues[K]) => setV((prev) => ({ ...prev, [key]: value }));

  const providers = options.data?.providers ?? [];

  const submit = () => {
    if (!v.name.trim()) {
      setNameError(tr('save.nameRequired'));
      return;
    }
    // PLQ-433: a provider without a plan mode never gets "Plan first" (the switch shows why)
    const values = v.planFirst && providerPlanSupport(providers, v.provider).status === 'unsupported' ? { ...v, planFirst: false } : v;
    save.mutate(values, {
      onSuccess: (saved) => {
        toast.success(agent ? tr('save.saved') : tr('save.created', { name: saved.name }));
        onSaved(saved);
      },
      onError: (err) => toast.error(tr('save.failed'), { description: (err as Error).message }),
    });
  };

  return (
    <form
      id={id}
      className="space-y-8 pb-8"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Section title={tr('section.identity')} description={tr('section.identityHelp')}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex flex-col items-center gap-2">
            <AgentAvatar agent={{ name: v.name || tr('agent'), avatar: v.avatar || null, status: 'idle' }} size="xl" />
            <Input value={v.avatar} onChange={(e) => set('avatar', e.target.value)} className="w-20 text-center" aria-label={tr('field.avatar')} maxLength={200} />
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap gap-1">
              {AVATAR_SUGGESTIONS.map((e) => (
                <button
                  key={e}
                  type="button"
                  aria-label={tr('avatarOption', { emoji: e })}
                  onClick={() => set('avatar', e)}
                  className={cn('grid size-9 place-items-center rounded-lg text-lg hover:bg-hover', v.avatar === e && 'bg-selected ring-1 ring-accent')}
                >
                  {e === '🐝' ? <img src={DEFAULT_MASCOT} alt="" className="size-7 object-contain" /> : e}
                </button>
              ))}
            </div>
            <Field label={tr('field.name')} error={nameError}>
              {(p) => (
                <Input
                  {...p}
                  value={v.name}
                  onChange={(e) => {
                    set('name', e.target.value);
                    setNameError(null);
                  }}
                  placeholder={tr('field.namePlaceholder')}
                  maxLength={80}
                  data-autofocus
                />
              )}
            </Field>
          </div>
        </div>
        <Field label={tr('field.role')} help={tr('field.roleHelp')}>
          {(p) => <Input {...p} value={v.role} onChange={(e) => set('role', e.target.value)} placeholder={tr('field.rolePlaceholder')} maxLength={200} />}
        </Field>
        <Field label={tr('field.description')} help={tr('field.descriptionHelp')}>
          {(p) => <Textarea {...p} value={v.description} onChange={(e) => set('description', e.target.value)} maxLength={2000} />}
        </Field>
      </Section>

      <Section title={tr('section.personality')} description={tr('section.personalityHelp')}>
        <Field label={tr('field.traits')} help={tr('field.traitsHelp')}>
          {(p) => <ChipsInput id={p.id} value={v.traits} onChange={(t) => set('traits', t)} placeholder={tr('field.traitsPlaceholder')} />}
        </Field>
        <div className="flex flex-wrap gap-1">
          {traitSuggestions()
            .filter((t) => !v.traits.includes(t))
            .map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => set('traits', [...v.traits, t])}
                className="rounded-md border border-dashed border-border px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-fg"
              >
                + {t}
              </button>
            ))}
        </div>
        <Field label={tr('field.persona')}>
          {(p) => <Textarea {...p} value={v.persona} onChange={(e) => set('persona', e.target.value)} placeholder={tr('field.personaPlaceholder')} maxLength={4000} />}
        </Field>
      </Section>

      <Section title={tr('section.instructions')} description={tr('section.instructionsHelp')}>
        <Textarea
          value={v.instructions}
          onChange={(e) => set('instructions', e.target.value)}
          className="min-h-56 font-mono text-[13px]"
          placeholder={tr('field.instructionsPlaceholder')}
          aria-label={tr('section.instructions')}
        />
      </Section>

      <Section title={tr('section.model')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <ProviderModelFields providers={providers} provider={v.provider} model={v.model} onChange={(patch) => setV((prev) => ({ ...prev, ...patch }))} />
        </div>
        <PermissionsField value={v.permissions} onChange={(p) => set('permissions', p)} />
        <PlanFirstSwitch checked={v.planFirst} onChange={(on) => set('planFirst', on)} support={providerPlanSupport(providers, v.provider)} />
        <WhereFields knowledgeScope={v.knowledgeScope} storedRunner={agent?.runnerTarget} onChange={(patch) => setV((prev) => ({ ...prev, ...patch }))} />
        <NetworkAccessField value={v.network} onChange={(n) => set('network', n)} provider={v.provider} saved={agent?.network} />
      </Section>

      <Section title={tr('section.review')} description={tr('section.reviewHelp')}>
        <ReviewModelField providers={providers} value={v.reviewModels} onChange={(r) => set('reviewModels', r)} />
      </Section>

      <Section title={tr('section.guards')} description={tr('section.guardsHelp')}>
        <InvocationPolicyField value={v.invocationPolicy} onChange={(p) => set('invocationPolicy', p)} ownerId={agent ? (agent.ownerId ?? agent.authorId) : user.id} />
        <GuardsField value={v.guards} onChange={(g) => set('guards', g)} />
      </Section>

      <Section title={tr('section.skills')} description={tr('section.skillsHelp')}>
        {options.isLoading ? (
          <Spinner />
        ) : (
          <Picker options={options.data?.skills ?? []} value={v.skills} onChange={(s) => set('skills', s)} icon={<Sparkles />} emptyText={tr('skills.empty')} kindLabel={tr('skills.kind')} />
        )}
      </Section>

      <Section title={tr('section.apps')} description={tr('section.appsHelp')}>
        {options.isLoading ? (
          <Spinner />
        ) : (
          <Picker options={options.data?.apps ?? []} value={v.apps} onChange={(a) => set('apps', a)} icon={<Plug />} emptyText={tr('apps.empty')} kindLabel={tr('apps.kind')} />
        )}
      </Section>
    </form>
  );
}

/** /agents/new and /agents/$agentId/edit */
export function AgentEditorPage() {
  const params = useParams({ strict: false }) as { agentId?: string };
  const navigate = useNavigate();
  const { data, isLoading, error } = useAgent(params.agentId);
  const remove = useDeleteAgent();
  const [confirm, setConfirm] = useState(false);
  const [status, setStatus] = useState<AgentFormStatus>({ dirty: false, pending: false });
  const guard = useLeaveGuard(status.dirty);
  const agent = params.agentId ? data?.agent : null;

  if (params.agentId && isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (params.agentId && (error || !agent)) return <EmptyState className="h-full" icon={<Bot />} title={tr('editor.notFound')} description={(error as Error | null)?.message} />;

  const leave = () => void (agent ? navigate({ to: '/agents/$agentId', params: { agentId: agent.id } }) : navigate({ to: '/agents' }));
  return (
    <div className="flex h-full flex-col">
      <FormHeader
        title={agent ? tr('editor.title', { name: agent.name }) : tr('newAgent')}
        onCancel={leave}
        primary={{
          label: agent ? tr('save.save') : tr('save.create'),
          form: AGENT_FORM_ID,
          loading: status.pending,
          disabled: !!agent && !status.dirty,
        }}
        more={agent ? [{ label: tr('delete'), icon: <Trash2 className="size-4" />, danger: true, onSelect: () => setConfirm(true) }] : undefined}
      />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 pt-4 sm:px-6 sm:pt-6">
          <AgentForm
            id={AGENT_FORM_ID}
            agent={agent}
            onStatus={setStatus}
            onSaved={(a) => {
              guard.allowLeave();
              void navigate({ to: '/agents/$agentId', params: { agentId: a.id } });
            }}
          />
        </div>
      </div>
      {guard.dialog}
      {agent && (
        <ConfirmDialog
          open={confirm}
          onClose={() => setConfirm(false)}
          danger
          loading={remove.isPending}
          title={tr('delete.title', { name: agent.name })}
          description={tr('delete.description')}
          confirmLabel={tr('delete.confirm')}
          onConfirm={() =>
            remove.mutate(agent, {
              onSuccess: () => {
                toast.success(tr('delete.done'));
                guard.allowLeave();
                void navigate({ to: '/agents' });
              },
              onError: (err) => toast.error(tr('delete.failed'), { description: (err as Error).message }),
            })
          }
        />
      )}
    </div>
  );
}

export const AGENT_FORM_ID = 'agent-form';
