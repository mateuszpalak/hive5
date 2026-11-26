import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Bot, Check, Plug, Search, Sparkles, Trash2 } from 'lucide-react';
import { useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, cn, ConfirmDialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Textarea, toast } from '@/ui';
import { useAgent, useAgentOptions, useDeleteAgent, useRunnerDevices, useSaveAgent } from './api';
import { AgentAvatar, ChipsInput } from './components';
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
  };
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
export function Picker({ options, value, onChange, icon, emptyText, kindLabel }: { options: PickerOption[]; value: string[]; onChange: (v: string[]) => void; icon: ReactNode; emptyText: string; kindLabel: string }) {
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
                <span className={cn('mt-0.5 grid size-5 shrink-0 place-items-center rounded border', on ? 'border-accent bg-accent text-accent-fg' : 'border-border')}>{on && <Check className="size-3.5" />}</span>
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

export function AgentForm({ agent, onSaved }: { agent?: AgentDetails | null; onSaved: (a: AgentDetails) => void }) {
  const { projects } = useSession();
  const options = useAgentOptions();
  const devices = useRunnerDevices();
  const save = useSaveAgent(agent?.id);
  const [v, setV] = useState<AgentFormValues>(() => defaultValues(agent));
  const [nameError, setNameError] = useState<string | null>(null);
  // reset only when switching agents (status updates refetch the agent and must not wipe edits)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setV(defaultValues(agent)), [agent?.id]);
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
    save.mutate(v, {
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
                <button key={e} type="button" aria-label={`Awatar ${e}`} onClick={() => set('avatar', e)} className={cn('grid size-9 place-items-center rounded-lg text-lg hover:bg-surface-2', v.avatar === e && 'bg-accent-soft ring-1 ring-accent')}>
                  {e}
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
            <button key={t} type="button" onClick={() => set('traits', [...v.traits, t])} className="rounded-md border border-dashed border-border px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-fg">
              + {t}
            </button>
          ))}
        </div>
        <Field label="Persona">
          {(p) => <Textarea {...p} value={v.persona} onChange={(e) => set('persona', e.target.value)} placeholder="np. Doświadczony inżynier, który tłumaczy swoje uwagi i proponuje konkretne poprawki." maxLength={4000} />}
        </Field>
      </Section>

      <Section title="Instrukcje" description="Instrukcje systemowe. Zasady organizacji i projektu oraz pamięć użytkownika są dołączane automatycznie.">
        <Textarea value={v.instructions} onChange={(e) => set('instructions', e.target.value)} className="min-h-56 font-mono text-[13px]" placeholder={'## Jak pracujesz\n- …'} aria-label="Instrukcje" />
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
        <fieldset className="space-y-2">
          <legend className="mb-1.5 text-sm font-medium">Uprawnienia</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {(Object.keys(PERMISSIONS) as AgentFormValues['permissions'][]).map((mode) => (
              <label key={mode} className={cn('flex cursor-pointer flex-col gap-1 rounded-lg border p-3 transition-colors', v.permissions === mode ? 'border-accent bg-accent-soft/40' : 'border-border hover:bg-surface-2')}>
                <span className="flex items-center gap-2 text-sm font-medium">
                  <input type="radio" name="permissions" value={mode} checked={v.permissions === mode} onChange={() => set('permissions', mode)} className="accent-[var(--color-accent)]" />
                  {PERMISSIONS[mode].label}
                </span>
                <span className="text-xs text-muted">{PERMISSIONS[mode].description}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Zakres wiedzy" help="Z jakiej wiedzy agent korzysta domyślnie.">
            {(p) => (
              <Select
                {...p}
                value={v.knowledgeScope.kind === 'project' ? v.knowledgeScope.projectId : 'org'}
                onChange={(e) => set('knowledgeScope', e.target.value === 'org' ? { kind: 'org' } : { kind: 'project', projectId: e.target.value })}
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
            help={v.runnerTarget === 'server' ? 'Na serwerze Hive5 — działa także po zamknięciu laptopa.' : 'Na urządzeniu z Ustawienia → Urządzenia; gdy jest offline, przebieg czeka (albo przenieś go na serwer).'}
          >
            {(p) => (
              <Select {...p} value={v.runnerTarget} onChange={(e) => set('runnerTarget', e.target.value)}>
                <option value="server">Serwer Hive5</option>
                <option value="my-device">Moje urządzenie (dowolne online)</option>
                {(devices.data ?? []).map((d) => (
                  <option key={d.id} value={`device:${d.id}`}>
                    Urządzenie: {d.name}
                    {d.online ? '' : ' (offline)'}
                  </option>
                ))}
                {v.runnerTarget.startsWith('device:') && !(devices.data ?? []).some((d) => `device:${d.id}` === v.runnerTarget) && <option value={v.runnerTarget}>Nieznane urządzenie</option>}
              </Select>
            )}
          </Field>
        </div>
      </Section>

      <Section title="Skille" description="Instrukcje specjalistyczne (SKILL.md) dostępne dla agenta.">
        {options.isLoading ? <Spinner /> : <Picker options={options.data?.skills ?? []} value={v.skills} onChange={(s) => set('skills', s)} icon={<Sparkles />} emptyText="Brak skilli — dodaj je w Marketplace." kindLabel="skill" />}
      </Section>

      <Section title="Aplikacje" description="Integracje, z których narzędzi agent może korzystać (np. GitHub, Linear, Sentry).">
        {options.isLoading ? <Spinner /> : <Picker options={options.data?.apps ?? []} value={v.apps} onChange={(a) => set('apps', a)} icon={<Plug />} emptyText="Brak aplikacji — zainstaluj je w Marketplace." kindLabel="aplikacja" />}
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

  if (params.agentId && isLoading) return <div className="grid h-full place-items-center"><Spinner className="size-6" /></div>;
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
