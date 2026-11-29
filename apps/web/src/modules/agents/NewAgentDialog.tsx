import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Check, Info, MessageSquare, PencilLine, Shuffle, SlidersHorizontal, Users } from 'lucide-react';
import { Badge, Button, CATALOG_MASCOTS, cn, DEFAULT_MASCOT, Dialog, EmptyState, Field, Input, Select, Spinner, toast } from '@/ui';
import { useCatalogItem, useCatalogItems } from '@/shell';
import type { CatalogItemDetail, CatalogItemView } from '@hive/contracts';
import { defaultValues } from './AgentForm';
import { useAgentOptions } from './api';
import { AgentAvatar } from './components';
import { useCreateAgents } from './create-agents';
import { missingDependencies, stashFullFormDraft, templateFields, valuesFromTemplate } from './new-agent';
import { useTemplateDetails } from './template-parts';
import { availableTeams, teamTemplate, type NewAgentRequest, type TeamTemplate } from './team-templates';
import type { AgentFormValues } from './types';

/**
 * U6 — „Nowy agent” in two steps: 1. pick a template, a whole team or „Od zera”; 2. only what matters
 * now (look, name, one sentence, model). Everything else becomes the checklist in the agent's DM.
 */
type Pick = { kind: 'template'; slug: string } | { kind: 'team'; id: string } | { kind: 'blank' };

function initialPick(req: NewAgentRequest): Pick | null {
  if (req.team && teamTemplate(req.team)) return { kind: 'team', id: req.team };
  if (req.template) return { kind: 'template', slug: req.template };
  if (req.start === 'blank') return { kind: 'blank' };
  return null;
}

export function NewAgentDialog({ request, onClose }: { request: NewAgentRequest; onClose: () => void }) {
  const [pick, setPick] = useState<Pick | null>(() => initialPick(request));
  const { create, progress, busy } = useCreateAgents();
  const close = () => !busy && onClose();
  const finish = async (list: AgentFormValues[]) => {
    const { created, error } = await create(list);
    if (error) {
      toast.error(created.length ? `Utworzono ${created.length} z ${list.length} agentów` : 'Nie udało się utworzyć agenta', { description: error.message });
      if (created.length === 0) return;
    } else {
      toast.success(created.length === 1 ? `${created[0]!.name} jest w zespole` : `Zespół gotowy: ${created.length} agentów`, { description: 'Resztę ustawień znajdziesz na liście u góry rozmowy.' });
    }
    onClose();
  };

  if (!pick) return <ChooseStep onPick={setPick} onClose={close} />;
  if (pick.kind === 'team') return <TeamStep team={teamTemplate(pick.id)!} onBack={() => setPick(null)} onClose={close} onCreate={finish} progress={progress} />;
  return pick.kind === 'template' ? (
    <TemplateCustomize slug={pick.slug} onBack={() => setPick(null)} onClose={close} onCreate={(v) => void finish([v])} busy={busy} />
  ) : (
    <CustomizeStep template={null} initial={defaultValues()} onBack={() => setPick(null)} onClose={close} onCreate={(v) => void finish([v])} busy={busy} />
  );
}

// ---- step 1: what to start from --------------------------------------------------------------------

/** ←/→/↑/↓ move between the cards of one grid (Tab still goes through everything). */
function onGridKeyDown(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-pick]')];
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  const top = items[0]!.offsetTop;
  const cols = Math.max(1, items.filter((el) => el.offsetTop === top).length);
  const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -cols : cols;
  const next = items[i + step];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

const CARD =
  'group flex h-full w-full items-start gap-3 rounded-xl border bg-surface p-3 text-left transition-[border-color,background-color,box-shadow] duration-200 ease-out hover:border-accent/70 hover:bg-accent-soft/25 hover:shadow-[0_6px_18px_-8px_rgb(120_53_15/0.35)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none';

function ChooseStep({ onPick, onClose }: { onPick: (p: Pick) => void; onClose: () => void }) {
  const items = useCatalogItems('agent');
  const list = items.data ?? [];
  const details = useTemplateDetails(list);
  const teams = availableTeams(list.map((i) => i.slug));
  const bySlug = new Map(list.map((i, n) => [i.slug, { item: i, detail: details[n]?.data ?? null }]));
  return (
    <Dialog open onClose={onClose} size="xl" title="Nowy agent" description="Wybierz szablon albo zacznij od zera. Instrukcje, skille i uprawnienia dokończysz potem w rozmowie z agentem.">
      <div className="space-y-6 pt-1">
        <ul aria-label="Szablony agentów" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" onKeyDown={onGridKeyDown}>
          <li>
            <button type="button" data-pick data-autofocus onClick={() => onPick({ kind: 'blank' })} className={cn(CARD, 'border-dashed border-subtle/60')}>
              <span className="relative grid size-10 shrink-0 place-items-center" aria-hidden>
                <img src={DEFAULT_MASCOT} alt="" draggable={false} className="size-10 object-contain opacity-90 select-none" />
                <PencilLine className="absolute -right-1 -bottom-0.5 size-4 rounded bg-surface text-muted" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">Od zera</span>
                <span className="block text-xs text-pretty text-muted">Własna nazwa, rola i wygląd. Reszta w rozmowie.</span>
              </span>
            </button>
          </li>
          {items.isLoading && [0, 1, 2, 3, 4].map((n) => <li key={n} aria-hidden className="h-[4.75rem] animate-pulse rounded-xl bg-surface-2" />)}
          {list.map((item, n) => (
            <li key={item.slug}>
              <TemplatePickCard item={item} detail={details[n]?.data ?? null} onPick={() => onPick({ kind: 'template', slug: item.slug })} />
            </li>
          ))}
        </ul>
        {items.isError && <p className="text-sm text-danger">Nie udało się wczytać szablonów: {(items.error as Error).message}</p>}

        {teams.length > 0 && (
          <section aria-labelledby="new-agent-teams" className="space-y-2">
            <div>
              <h3 id="new-agent-teams" className="text-sm font-semibold">
                Cały zespół naraz
              </h3>
              <p className="text-xs text-muted">Kilku agentów z katalogu, którzy przekazują sobie pracę. Każdy dostanie swoją listę do dokończenia.</p>
            </div>
            <ul className="grid gap-2 sm:grid-cols-2" onKeyDown={onGridKeyDown}>
              {teams.map((t) => (
                <li key={t.id}>
                  <button type="button" data-pick onClick={() => onPick({ kind: 'team', id: t.id })} className={cn(CARD, 'border-border')}>
                    <span className="min-w-0 flex-1 space-y-2">
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{t.name}</span>
                        <span className="text-xs text-muted tabular-nums">{t.agents.length} agentów</span>
                      </span>
                      <span className="flex -space-x-2" aria-hidden>
                        {t.agents.map((slug) => {
                          const e = bySlug.get(slug);
                          return (
                            <span key={slug} className="rounded-full ring-2 ring-surface">
                              <AgentAvatar agent={{ name: e?.item.name ?? slug, avatar: e?.detail ? templateFields(e.detail).avatar : (e?.item.icon ?? null), status: 'idle', slug }} size="sm" />
                            </span>
                          );
                        })}
                      </span>
                      <span className="block text-xs text-pretty text-muted">{t.agents.map((s) => bySlug.get(s)?.item.name ?? s).join(' · ')}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
          Szukasz czegoś innego?
          <Link to="/marketplace" search={{ tab: 'agent' }} onClick={onClose} className="inline-flex items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
            Więcej w Marketplace <ArrowRight className="size-3.5" />
          </Link>
        </p>
      </div>
    </Dialog>
  );
}

function TemplatePickCard({ item, detail, onPick }: { item: CatalogItemView; detail: CatalogItemDetail | null; onPick: () => void }) {
  const t = detail ? templateFields(detail) : null;
  return (
    <button type="button" data-pick onClick={onPick} className={cn(CARD, 'border-border')}>
      <AgentAvatar agent={{ name: item.name, avatar: t?.avatar ?? item.icon, status: 'idle', slug: item.slug }} size="md" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-semibold">{item.name}</span>
          {item.installed && <Badge tone="success">W zespole</Badge>}
        </span>
        <span className="line-clamp-2 text-xs text-pretty text-muted">{t?.role || item.description}</span>
      </span>
    </button>
  );
}

// ---- step 2: only what matters now ---------------------------------------------------------------

/** The plush mascots (stored as the emoji they ship with, so the avatar resolves to the art). */
const MASCOT_CHOICES: { avatar: string; label: string }[] = [{ avatar: '🐝', label: 'Pszczoła' }, ...Object.entries(CATALOG_MASCOTS).map(([slug, avatar]) => ({ avatar, label: slug }))];

function TemplateCustomize({ slug, onBack, onClose, onCreate, busy }: { slug: string; onBack: () => void; onClose: () => void; onCreate: (v: AgentFormValues) => void; busy: boolean }) {
  const item = useCatalogItem('agent', slug);
  if (item.isLoading || !item.data) {
    return (
      <Dialog open onClose={onClose} size="md" title="Dopasuj agenta">
        {item.isError || (!item.isLoading && !item.data) ? (
          <EmptyState
            size="sm"
            title="Nie znaleziono szablonu"
            description={item.error ? (item.error as Error).message : `W katalogu nie ma agenta „${slug}”.`}
            action={<Button onClick={onBack}>Inne szablony</Button>}
          />
        ) : (
          <Spinner className="mx-auto my-10 size-6" />
        )}
      </Dialog>
    );
  }
  return <CustomizeStep template={item.data} initial={valuesFromTemplate(item.data)} onBack={onBack} onClose={onClose} onCreate={onCreate} busy={busy} />;
}

function CustomizeStep({
  template,
  initial,
  onBack,
  onClose,
  onCreate,
  busy,
}: {
  template: CatalogItemDetail | null;
  initial: AgentFormValues;
  onBack: () => void;
  onClose: () => void;
  onCreate: (v: AgentFormValues) => void;
  busy: boolean;
}) {
  const formId = useId();
  const navigate = useNavigate();
  const options = useAgentOptions();
  const [v, setV] = useState<AgentFormValues>(initial);
  const [nameError, setNameError] = useState<string | null>(null);
  const set = <K extends keyof AgentFormValues>(key: K, value: AgentFormValues[K]) => setV((prev) => ({ ...prev, [key]: value }));
  const provider = options.data?.providers.find((p) => p.id === v.provider);
  const models = useMemo(() => {
    const list = provider?.models ?? [{ id: v.model, label: v.model }];
    return list.some((m) => m.id === v.model) ? list : [...list, { id: v.model, label: v.model }];
  }, [provider, v.model]);
  const missing = template ? missingDependencies(template.dependencies.filter((d) => d.kind !== 'agent')) : [];
  const shuffle = () => {
    const others = MASCOT_CHOICES.filter((m) => m.avatar !== v.avatar);
    set('avatar', others[Math.floor(Math.random() * others.length)]!.avatar);
  };
  const submit = () => {
    if (!v.name.trim()) {
      setNameError('Podaj nazwę agenta');
      return;
    }
    // „one sentence” doubles as the team-facing description of an agent made from scratch
    onCreate(template ? v : { ...v, description: v.description || v.role });
  };
  const allSettings = () => {
    stashFullFormDraft(template?.slug ?? null, v);
    void navigate({ to: '/agents/new', search: template ? { start: 'template', template: template.slug, full: true } : { start: 'blank', full: true } });
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      persistent={busy}
      size="md"
      title={template ? `Dopasuj: ${template.name}` : 'Nowy agent od zera'}
      description="Tylko to, co potrzebne na start. Resztę dokończysz z listy w rozmowie z agentem."
      footer={
        <>
          <Button variant="ghost" className="mr-auto max-sm:order-last max-sm:mr-0 max-sm:w-full" icon={<SlidersHorizontal className="size-4" />} onClick={allSettings} disabled={busy}>
            Wszystkie ustawienia
          </Button>
          <Button variant="outline" className="max-sm:flex-1" onClick={onBack} disabled={busy}>
            Wstecz
          </Button>
          <Button type="submit" form={formId} variant="primary" className="max-sm:flex-1" icon={<MessageSquare className="size-4" />} loading={busy}>
            Utwórz i napisz
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="space-y-4 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <fieldset className="flex items-start gap-4">
          <legend className="sr-only">Wygląd</legend>
          <AgentAvatar agent={{ name: v.name || 'Agent', avatar: v.avatar || null, status: 'idle', ...(template ? { slug: template.slug } : {}) }} size="xl" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Wygląd</span>
              <Button size="sm" variant="ghost" icon={<Shuffle className="size-3.5" />} onClick={shuffle}>
                Losuj
              </Button>
            </div>
            <div className="flex flex-wrap gap-1">
              {MASCOT_CHOICES.map((m) => (
                <button
                  key={m.avatar}
                  type="button"
                  aria-label={`Maskotka: ${m.label}`}
                  aria-pressed={v.avatar === m.avatar}
                  onClick={() => set('avatar', m.avatar)}
                  className={cn(
                    'grid size-10 place-items-center rounded-lg transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    v.avatar === m.avatar && 'bg-accent-soft ring-1 ring-accent',
                  )}
                >
                  <AgentAvatar agent={{ name: m.label, avatar: m.avatar, status: 'idle' }} size="sm" />
                </button>
              ))}
            </div>
          </div>
        </fieldset>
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
        <Field label="Jednym zdaniem" help="Za co agent odpowiada. Tak przedstawi się zespołowi.">
          {(p) => <Input {...p} value={v.role} onChange={(e) => set('role', e.target.value)} placeholder="np. Recenzuje pull requesty pod kątem bezpieczeństwa" maxLength={200} />}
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
        {missing.length > 0 && (
          <p className="flex items-start gap-2 text-xs text-muted">
            <Info className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>Szablon używa elementów, których nie ma jeszcze w organizacji: {missing.map((d) => d.name ?? d.slug).join(', ')}. Przypomnimy o nich na liście w rozmowie.</span>
          </p>
        )}
      </form>
    </Dialog>
  );
}

// ---- a whole team -----------------------------------------------------------------------------------

function TeamStep({
  team,
  onBack,
  onClose,
  onCreate,
  progress,
}: {
  team: TeamTemplate;
  onBack: () => void;
  onClose: () => void;
  onCreate: (v: AgentFormValues[]) => Promise<void>;
  progress: { done: number; total: number } | null;
}) {
  const items = useCatalogItems('agent');
  const members = team.agents.map((slug) => (items.data ?? []).find((i) => i.slug === slug)).filter((i): i is CatalogItemView => !!i);
  const details = useTemplateDetails(members);
  // a template that already is in the team starts unticked (it would be a second copy)
  const [skip, setSkip] = useState<Set<string> | null>(null);
  const skipped = skip ?? new Set(members.filter((m) => m.installed).map((m) => m.slug));
  const ready = details.every((d) => d.data);
  const chosen = members.flatMap((m, n) => (skipped.has(m.slug) || !details[n]?.data ? [] : [details[n]!.data]));
  const first = chosen[0];
  const busy = progress !== null;
  const toggle = (slug: string) => {
    const next = new Set(skipped);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    setSkip(next);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      persistent={busy}
      size="lg"
      title={team.name}
      description={team.description}
      footer={
        <>
          {progress && (
            <p role="status" className="mr-auto self-center text-sm text-muted tabular-nums">
              Tworzę {Math.min(progress.done + 1, progress.total)} z {progress.total}…
            </p>
          )}
          <Button variant="outline" onClick={onBack} disabled={busy}>
            Wstecz
          </Button>
          <Button variant="primary" icon={<Users className="size-4" />} loading={busy} disabled={!ready || chosen.length === 0} onClick={() => void onCreate(chosen.map((d) => valuesFromTemplate(d)))}>
            {chosen.length === 1 ? 'Utwórz agenta' : `Utwórz zespół · ${chosen.length}`}
          </Button>
        </>
      }
    >
      {items.isLoading ? (
        <Spinner className="mx-auto my-10 size-6" />
      ) : (
        <div className="space-y-3 pt-1">
          <ul aria-label="Agenci w zespole" className="divide-y divide-border rounded-xl border border-border">
            {members.map((m, n) => {
              const d = details[n]?.data ?? null;
              const t = d ? templateFields(d) : null;
              const on = !skipped.has(m.slug);
              return (
                <li key={m.slug}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-2">
                    <input type="checkbox" checked={on} onChange={() => toggle(m.slug)} disabled={busy} className="size-4 accent-[var(--color-accent)]" aria-label={`Dodaj: ${m.name}`} />
                    <AgentAvatar agent={{ name: m.name, avatar: t?.avatar ?? m.icon, status: 'idle', slug: m.slug }} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <span className="truncate">{m.name}</span>
                        {m.installed && <Badge tone="success">W zespole</Badge>}
                      </span>
                      <span className="block truncate text-xs text-muted">{t ? t.role || m.description : ' '}</span>
                    </span>
                    {progress && on && chosen.findIndex((c) => c.slug === m.slug) < progress.done && <Check className="size-4 text-success" aria-label="Utworzony" />}
                  </label>
                </li>
              );
            })}
          </ul>
          <TeamNote first={first?.name ?? null} />
        </div>
      )}
    </Dialog>
  );
}

function TeamNote({ first }: { first: string | null }): ReactNode {
  return (
    <p className="flex items-start gap-2 text-xs text-muted">
      <Info className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>
        Każdy agent dostanie w swojej rozmowie listę rzeczy do dokończenia: instrukcje, skille, uprawnienia, projekt.
        {first ? ` Zaczniesz od rozmowy z ${first}.` : ''}
      </span>
    </p>
  );
}
