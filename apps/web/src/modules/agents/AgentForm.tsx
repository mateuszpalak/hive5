import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Bot, Check, Plug, Search, Sparkles, Trash2 } from 'lucide-react';
import {
  AGENT_INVOCATION_MODE_LABELS,
  AGENT_INVOCATION_MODES,
  DEFAULT_AGENT_GUARDS,
  DEFAULT_AGENT_INVOCATION_POLICY,
  type AgentGuardSettings,
  type AgentInvocationMode,
  type AgentInvocationPolicy,
  type OrgMembersResponse,
} from '@hive/contracts';
import { api, coreKeys, useSession } from '@/shell';
import { Avatar, Badge, Button, Card, CardHeader, cn, ConfirmDialog, DEFAULT_MASCOT, EmptyState, Field, Input, PageHeader, Select, Spinner, Switch, Textarea, toast } from '@/ui';
import { useAgent, useAgentOptions, useDeleteAgent, useRunnerDevices, useSaveAgent } from './api';
import { AgentAvatar, ChipsInput } from './components';
import { PlanFirstSwitch, providerPlanSupport } from './plan-first';
import { AVATAR_SUGGESTIONS, PERMISSIONS } from './format';
import type { AgentDetails, AgentFormValues, PickerOption } from './types';

const TRAIT_SUGGESTIONS = ['dokładny', 'zwięzły', 'dociekliwy', 'pragmatyczny', 'życzliwy', 'krytyczny', 'systematyczny', 'kreatywny'];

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
    runnerTarget: agent?.runnerTarget ?? 'server',
    invocationPolicy: agent?.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY,
    guards: agent?.guards ?? DEFAULT_AGENT_GUARDS,
    planFirst: agent?.planFirst ?? false,
  };
}

const INVOCATION_HELP: Record<AgentInvocationMode, string> = {
  owner: 'Tylko Ty (właściciel) możesz go wołać w czacie i używać w swoich workflow.',
  allowlist: 'Ty i wybrane osoby.',
  channel_members: 'Każdy, kto może pisać w rozmowie, w której pada wzmianka (dotychczasowe zachowanie).',
  nobody: 'Wzmianki i DM nie uruchamiają agenta. Twoje workflow i automatyzacje nadal działają.',
};

/** PLAN §15.1 p.3c — „kto może mnie wołać” with the allowlist picker. */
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
      <legend className="mb-1.5 text-sm font-medium">Kto może mnie wołać</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {AGENT_INVOCATION_MODES.map((mode) => (
          <label
            key={mode}
            className={cn('flex cursor-pointer flex-col gap-1 rounded-lg border p-3 transition-colors', value.mode === mode ? 'border-accent bg-accent-soft/40' : 'border-border hover:bg-surface-2')}
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <input type="radio" name="invocation" value={mode} checked={value.mode === mode} onChange={() => onChange({ ...value, mode })} className="accent-[var(--color-accent)]" />
              {AGENT_INVOCATION_MODE_LABELS[mode]}
            </span>
            <span className="text-xs text-muted">{INVOCATION_HELP[mode]}</span>
          </label>
        ))}
      </div>
      {value.mode === 'allowlist' && (
        <div className="rounded-lg border border-border p-2">
          {members.isLoading ? (
            <Spinner />
          ) : (
            <ul className="max-h-56 space-y-0.5 overflow-y-auto scrollbar-thin" aria-label="Osoby, które mogą wołać agenta">
              {(members.data?.members ?? [])
                .filter((m) => m.userId !== ownerId)
                .map((m) => (
                  <li key={m.userId}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-2">
                      <input type="checkbox" checked={selected.has(m.userId)} onChange={() => toggle(m.userId)} className="accent-[var(--color-accent)]" />
                      <Avatar name={m.user.name || m.user.email} src={m.user.avatarUrl} size="xs" />
                      <span className="min-w-0 flex-1 truncate">{m.user.name || m.user.email}</span>
                    </label>
                  </li>
                ))}
            </ul>
          )}
          {value.allowlist.length === 0 && !members.isLoading && <p className="px-2 pt-1 text-xs text-muted">Nikogo nie wybrano — agenta możesz wołać tylko Ty.</p>}
        </div>
      )}
      <p className="text-xs text-muted">
        W czacie właściciel (i administrator) może napisać do agenta: <code>!stop</code> przerywa bieżący przebieg, <code>!reset</code> zaczyna nową sesję, <code>!off</code> wyłącza agenta,{' '}
        <code>!on</code> włącza go ponownie.
      </p>
    </fieldset>
  );
}

/** PLAN §15.1 p.4 — guard hooks. */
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
        'Dokańczaj listę TODO',
        'Gdy agent chce skończyć z niedokończonymi pozycjami TODO, wraca do pracy.',
        <div className="flex items-center gap-2">
          {value.todoContinuation.enabled && (
            <Select
              value={String(value.todoContinuation.maxPerPrompt)}
              onChange={(e) => onChange({ ...value, todoContinuation: { ...value.todoContinuation, maxPerPrompt: Number(e.target.value) } })}
              className="w-auto"
              aria-label="Ile razy na polecenie"
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  maks. {n}×
                </option>
              ))}
            </Select>
          )}
          <Switch
            label="Dokańczaj listę TODO"
            checked={value.todoContinuation.enabled}
            onChange={(on) => onChange({ ...value, todoContinuation: { enabled: on, maxPerPrompt: value.todoContinuation.maxPerPrompt || 3 } })}
          />
        </div>,
      )}
      {row(
        'Zawsze odpowiadaj w czacie',
        'Tura wywołana z czatu nie kończy się bez odpowiedzi dla osoby, która wołała agenta.',
        <Switch label="Zawsze odpowiadaj w czacie" checked={value.replyGuard} onChange={(on) => onChange({ ...value, replyGuard: on })} />,
      )}
      {row(
        'Przypominaj zadanie po kompaktowaniu',
        'Gdy kontekst rozmowy zostanie skompaktowany, agent dostaje ponownie zadanie, kryteria akceptacji i listę TODO.',
        <Switch label="Przypominaj zadanie po kompaktowaniu" checked={value.reinjectAfterCompact} onChange={(on) => onChange({ ...value, reinjectAfterCompact: on })} />,
      )}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} description={description} />
      <div className="space-y-4 p-4">{children}</div>
    </Card>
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
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Szukaj: ${kindLabel}`} className="pl-9" aria-label={`Szukaj: ${kindLabel}`} />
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
                  on ? 'border-accent bg-accent-soft/40' : 'border-border hover:bg-surface-2',
                  disabled && 'cursor-not-allowed opacity-60 hover:bg-transparent',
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
                  {!o.installed && <Badge className="mt-1">Zainstaluj w Marketplace</Badge>}
                </span>
              </button>
            </li>
          );
        })}
        {unknown.map((slug) => (
          <li key={slug}>
            <button type="button" onClick={() => toggle(slug)} className="flex w-full items-center gap-3 rounded-lg border border-danger/40 p-3 text-left text-sm">
              <span className="grid size-5 place-items-center rounded border border-accent bg-accent text-accent-fg">
                <Check className="size-3.5" />
              </span>
              <span className="flex-1">
                {slug} <span className="text-xs text-danger">— niedostępny (kliknij, aby usunąć)</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** „Uprawnienia”: what the agent may change without asking (shared by the form and the setup checklist). */
export function PermissionsField({ value, onChange }: { value: AgentFormValues['permissions']; onChange: (v: AgentFormValues['permissions']) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-sm font-medium">Uprawnienia</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {(Object.keys(PERMISSIONS) as AgentFormValues['permissions'][]).map((mode) => (
          <label
            key={mode}
            className={cn('flex cursor-pointer flex-col gap-1 rounded-lg border p-3 transition-colors', value === mode ? 'border-accent bg-accent-soft/40' : 'border-border hover:bg-surface-2')}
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

/** „Zakres wiedzy” + „Gdzie działa” (shared by the form and the setup checklist). */
export function WhereFields({
  knowledgeScope,
  runnerTarget,
  onChange,
}: {
  knowledgeScope: AgentFormValues['knowledgeScope'];
  runnerTarget: string;
  onChange: (patch: Partial<Pick<AgentFormValues, 'knowledgeScope' | 'runnerTarget'>>) => void;
}) {
  const { projects } = useSession();
  const devices = useRunnerDevices();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Zakres wiedzy" help="Z jakiej wiedzy agent korzysta domyślnie.">
        {(p) => (
          <Select
            {...p}
            value={knowledgeScope.kind === 'project' ? knowledgeScope.projectId : 'org'}
            onChange={(e) => onChange({ knowledgeScope: e.target.value === 'org' ? { kind: 'org' } : { kind: 'project', projectId: e.target.value } })}
          >
            <option value="org">Cała organizacja</option>
            {projects.map((pr) => (
              <option key={pr.id} value={pr.id}>
                Projekt: {pr.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field
        label="Gdzie działa"
        help={
          runnerTarget === 'server'
            ? 'Na serwerze Hive5 — działa także po zamknięciu laptopa.'
            : 'Na urządzeniu z Ustawienia → Urządzenia; gdy jest offline, przebieg czeka (albo przenieś go na serwer).'
        }
      >
        {(p) => (
          <Select {...p} value={runnerTarget} onChange={(e) => onChange({ runnerTarget: e.target.value })}>
            <option value="server">Serwer Hive5</option>
            <option value="my-device">Moje urządzenie (dowolne online)</option>
            {(devices.data ?? []).map((d) => (
              <option key={d.id} value={`device:${d.id}`}>
                Urządzenie: {d.name}
                {d.online ? '' : ' (offline)'}
              </option>
            ))}
            {runnerTarget.startsWith('device:') && !(devices.data ?? []).some((d) => `device:${d.id}` === runnerTarget) && <option value={runnerTarget}>Nieznane urządzenie</option>}
          </Select>
        )}
      </Field>
    </div>
  );
}

export function AgentForm({
  agent,
  initial,
  onSaved,
}: {
  agent?: AgentDetails | null;
  /** pre-filled values for a new agent (e.g. from a template) */ initial?: AgentFormValues;
  onSaved: (a: AgentDetails) => void;
}) {
  const { user } = useSession();
  const options = useAgentOptions();
  const save = useSaveAgent(agent?.id);
  const [v, setV] = useState<AgentFormValues>(() => (agent ? defaultValues(agent) : (initial ?? defaultValues())));
  const [nameError, setNameError] = useState<string | null>(null);
  // reset only when switching agents (status updates refetch the agent and must not wipe edits)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setV(agent ? defaultValues(agent) : (initial ?? defaultValues())), [agent?.id]);
  const set = <K extends keyof AgentFormValues>(key: K, value: AgentFormValues[K]) => setV((prev) => ({ ...prev, [key]: value }));

  const providers = options.data?.providers ?? [];
  const provider = providers.find((p) => p.id === v.provider);
  const models = useMemo(() => {
    const list = provider?.models ?? [{ id: v.model, label: v.model }];
    return list.some((m) => m.id === v.model) ? list : [...list, { id: v.model, label: v.model }];
  }, [provider, v.model]);

  const submit = () => {
    if (!v.name.trim()) {
      setNameError('Podaj nazwę agenta');
      return;
    }
    // PLQ-433: a provider without a plan mode never gets „Najpierw plan” (the switch shows why)
    const values = v.planFirst && providerPlanSupport(providers, v.provider).status === 'unsupported' ? { ...v, planFirst: false } : v;
    save.mutate(values, {
      onSuccess: (saved) => {
        toast.success(agent ? 'Zapisano zmiany' : `Utworzono agenta ${saved.name}`);
        onSaved(saved);
      },
      onError: (err) => toast.error('Nie udało się zapisać agenta', { description: (err as Error).message }),
    });
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Section title="Tożsamość" description="Jak agent nazywa się i przedstawia zespołowi.">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex flex-col items-center gap-2">
            <AgentAvatar agent={{ name: v.name || 'Agent', avatar: v.avatar || null, status: 'idle' }} size="xl" />
            <Input value={v.avatar} onChange={(e) => set('avatar', e.target.value)} className="w-20 text-center" aria-label="Awatar (emoji lub URL)" maxLength={200} />
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap gap-1">
              {AVATAR_SUGGESTIONS.map((e) => (
                <button
                  key={e}
                  type="button"
                  aria-label={`Awatar ${e}`}
                  onClick={() => set('avatar', e)}
                  className={cn('grid size-9 place-items-center rounded-lg text-lg hover:bg-surface-2', v.avatar === e && 'bg-accent-soft ring-1 ring-accent')}
                >
                  {e === '🐝' ? <img src={DEFAULT_MASCOT} alt="" className="size-7 object-contain" /> : e}
                </button>
              ))}
            </div>
            <Field label="Nazwa" error={nameError}>
              {(p) => (
                <Input
                  {...p}
                  value={v.name}
                  onChange={(e) => {
                    set('name', e.target.value);
                    setNameError(null);
                  }}
                  placeholder="np. Code Reviewer"
                  maxLength={80}
                  data-autofocus
                />
              )}
            </Field>
          </div>
        </div>
        <Field label="Rola" help="Jednym zdaniem: za co agent odpowiada.">
          {(p) => <Input {...p} value={v.role} onChange={(e) => set('role', e.target.value)} placeholder="np. Recenzent kodu dbający o bezpieczeństwo i czytelność" maxLength={200} />}
        </Field>
        <Field label="Opis" help="Widoczny dla zespołu na liście agentów.">
          {(p) => <Textarea {...p} value={v.description} onChange={(e) => set('description', e.target.value)} maxLength={2000} />}
        </Field>
      </Section>

      <Section title="Osobowość" description="Cechy i styl, w jakim agent pracuje i komunikuje się.">
        <Field label="Cechy" help="Enter lub przecinek dodaje cechę.">
          {(p) => <ChipsInput id={p.id} value={v.traits} onChange={(t) => set('traits', t)} placeholder="np. dokładny, zwięzły" />}
        </Field>
        <div className="flex flex-wrap gap-1">
          {TRAIT_SUGGESTIONS.filter((t) => !v.traits.includes(t)).map((t) => (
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
        <Field label="Persona">
          {(p) => (
            <Textarea
              {...p}
              value={v.persona}
              onChange={(e) => set('persona', e.target.value)}
              placeholder="np. Doświadczony inżynier, który tłumaczy swoje uwagi i proponuje konkretne poprawki."
              maxLength={4000}
            />
          )}
        </Field>
      </Section>

      <Section title="Instrukcje" description="Instrukcje systemowe. Zasady organizacji i projektu oraz pamięć użytkownika są dołączane automatycznie.">
        <Textarea
          value={v.instructions}
          onChange={(e) => set('instructions', e.target.value)}
          className="min-h-56 font-mono text-[13px]"
          placeholder={'## Jak pracujesz\n- …'}
          aria-label="Instrukcje"
        />
      </Section>

      <Section title="Model i uprawnienia">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Provider">
            {(p) => (
              <Select {...p} value={v.provider} onChange={(e) => set('provider', e.target.value)}>
                {providers.length === 0 && <option value={v.provider}>{v.provider}</option>}
                {providers.map((pr) => (
                  <option key={pr.id} value={pr.id} disabled={!pr.available}>
                    {pr.name}
                    {pr.available ? '' : ' — wkrótce'}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Model">
            {(p) => (
              <Select {...p} value={v.model} onChange={(e) => set('model', e.target.value)}>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <PermissionsField value={v.permissions} onChange={(p) => set('permissions', p)} />
        <PlanFirstSwitch checked={v.planFirst} onChange={(on) => set('planFirst', on)} support={providerPlanSupport(providers, v.provider)} />
        <WhereFields knowledgeScope={v.knowledgeScope} runnerTarget={v.runnerTarget} onChange={(patch) => setV((prev) => ({ ...prev, ...patch }))} />
      </Section>

      <Section title="Bezpieczniki" description="Kto może uruchamiać agenta i co pilnuje, żeby kończył pracę.">
        <InvocationPolicyField value={v.invocationPolicy} onChange={(p) => set('invocationPolicy', p)} ownerId={agent ? (agent.ownerId ?? agent.authorId) : user.id} />
        <GuardsField value={v.guards} onChange={(g) => set('guards', g)} />
      </Section>

      <Section title="Skille" description="Instrukcje specjalistyczne (SKILL.md) dostępne dla agenta.">
        {options.isLoading ? (
          <Spinner />
        ) : (
          <Picker options={options.data?.skills ?? []} value={v.skills} onChange={(s) => set('skills', s)} icon={<Sparkles />} emptyText="Brak skilli — dodaj je w Marketplace." kindLabel="skill" />
        )}
      </Section>

      <Section title="Aplikacje" description="Integracje, z których narzędzi agent może korzystać (np. GitHub, Linear, Sentry).">
        {options.isLoading ? (
          <Spinner />
        ) : (
          <Picker options={options.data?.apps ?? []} value={v.apps} onChange={(a) => set('apps', a)} icon={<Plug />} emptyText="Brak aplikacji — zainstaluj je w Marketplace." kindLabel="aplikacja" />
        )}
      </Section>

      <div className="sticky bottom-0 -mx-4 flex justify-end gap-2 border-t border-border bg-bg/90 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <Button type="submit" variant="primary" loading={save.isPending}>
          {agent ? 'Zapisz zmiany' : 'Utwórz agenta'}
        </Button>
      </div>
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
  const agent = params.agentId ? data?.agent : null;

  if (params.agentId && isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (params.agentId && (error || !agent)) return <EmptyState className="h-full" icon={<Bot />} title="Nie znaleziono agenta" description={(error as Error | null)?.message} />;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={agent ? `Edycja: ${agent.name}` : 'Nowy agent'}
        icon={<Bot />}
        actions={
          agent && (
            <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm(true)}>
              <span className="hidden sm:inline">Usuń</span>
            </Button>
          )
        }
      />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 pt-4 sm:px-6 sm:pt-6">
          <AgentForm agent={agent} onSaved={(a) => void navigate({ to: '/agents/$agentId', params: { agentId: a.id } })} />
        </div>
      </div>
      {agent && (
        <ConfirmDialog
          open={confirm}
          onClose={() => setConfirm(false)}
          danger
          loading={remove.isPending}
          title={`Usunąć agenta ${agent.name}?`}
          description="Agent zniknie z listy i czatów. Historia jego przebiegów zostanie zachowana."
          confirmLabel="Usuń agenta"
          onConfirm={() =>
            remove.mutate(agent, {
              onSuccess: () => {
                toast.success('Usunięto agenta');
                void navigate({ to: '/agents' });
              },
              onError: (err) => toast.error('Nie udało się usunąć agenta', { description: (err as Error).message }),
            })
          }
        />
      )}
    </div>
  );
}
