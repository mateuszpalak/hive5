import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Check, Copy, Info, MessageSquare, PencilLine, Shuffle, SlidersHorizontal, Users } from 'lucide-react';
import { Badge, Button, CATALOG_MASCOTS, cn, DEFAULT_MASCOT, Dialog, EmptyState, Field, Input, Spinner, toast } from '@/ui';
import { useCatalogItem, useCatalogItems } from '@/shell';
import type { CatalogItemDetail, CatalogItemView } from '@hive/contracts';
import { defaultValues } from './AgentForm';
import { useAgentOptions, useAgents } from './api';
import { AgentAvatar } from './components';
import { NetworkAccessField } from './network';
import { ProviderModelFields } from './ProviderFields';
import { useCreateAgents, type NewAgentEntry } from './create-agents';
import { missingDependencies, stashFullFormDraft, templateFields, valuesFromTemplate } from './new-agent';
import { useTemplateDetails } from './template-parts';
import { agentFromTemplate, availableTeams, teamTemplate, type NewAgentRequest, type TeamTemplate } from './team-templates';
import type { AgentDetails, AgentFormValues } from './types';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

/**
 * U6: "New agent" in two steps: 1. pick a template, a whole team or "From scratch"; 2. only what matters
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
  const finish = async (list: NewAgentEntry[]) => {
    const { created, error } = await create(list);
    if (!error && created.length === 0) return;
    if (error) {
      toast.error(created.length ? tr('dialog.createdSome', { created: created.length, total: list.length }) : tr('dialog.createFailed'), { description: error.message });
      if (created.length === 0) return;
    } else {
      toast.success(created.length === 1 ? tr('dialog.inTeam', { name: created[0]!.name }) : tr('dialog.teamReady', { count: created.length }), { description: tr('dialog.restHint') });
    }
    onClose();
  };

  if (!pick) return <ChooseStep onPick={setPick} onClose={close} />;
  if (pick.kind === 'team') return <TeamStep team={teamTemplate(pick.id)!} onBack={() => setPick(null)} onClose={close} onCreate={finish} progress={progress} />;
  return pick.kind === 'template' ? (
    <TemplateCustomize slug={pick.slug} onBack={() => setPick(null)} onClose={close} onCreate={(v, copy) => void finish([{ values: v, template: pick.slug, copy }])} busy={busy} />
  ) : (
    <CustomizeStep template={null} initial={defaultValues()} onBack={() => setPick(null)} onClose={close} onCreate={(v) => void finish([{ values: v }])} busy={busy} />
  );
}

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
  'group flex h-full w-full items-start gap-3 rounded-xl border bg-surface p-3 text-left transition-colors hover:border-border hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none';

function ChooseStep({ onPick, onClose }: { onPick: (p: Pick) => void; onClose: () => void }) {
  const items = useCatalogItems('agent');
  const agents = useAgents();
  const list = items.data ?? [];
  const details = useTemplateDetails(list);
  const teams = availableTeams(list.map((i) => i.slug));
  const bySlug = new Map(list.map((i, n) => [i.slug, { item: i, detail: details[n]?.data ?? null }]));
  return (
    <Dialog open onClose={onClose} size="xl" title={tr('newAgent')} description={tr('dialog.description')}>
      <div className="space-y-6 pt-1">
        <ul aria-label={tr('templates.label')} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" onKeyDown={onGridKeyDown}>
          <li>
            <button type="button" data-pick data-autofocus onClick={() => onPick({ kind: 'blank' })} className={cn(CARD, 'border-dashed border-subtle/60')}>
              <span className="relative grid size-10 shrink-0 place-items-center" aria-hidden>
                <img src={DEFAULT_MASCOT} alt="" draggable={false} className="size-10 object-contain opacity-90 select-none" />
                <PencilLine className="absolute -right-1 -bottom-0.5 size-4 rounded bg-surface text-muted" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{tr('page.blank')}</span>
                <span className="block text-xs text-pretty text-muted">{tr('dialog.blankHelp')}</span>
              </span>
            </button>
          </li>
          {items.isLoading && [0, 1, 2, 3, 4].map((n) => <li key={n} aria-hidden className="h-[4.75rem] animate-pulse rounded-xl bg-fill" />)}
          {list.map((item, n) => (
            <li key={item.slug}>
              <TemplatePickCard
                item={item}
                detail={details[n]?.data ?? null}
                inTeam={agentFromTemplate(agents.data ?? [], item.slug) !== null}
                onPick={() => onPick({ kind: 'template', slug: item.slug })}
              />
            </li>
          ))}
        </ul>
        {items.isError && <p className="text-sm text-danger">{tr('dialog.loadFailed', { error: (items.error as Error).message })}</p>}

        {teams.length > 0 && (
          <section aria-labelledby="new-agent-teams" className="space-y-2">
            <div>
              <h3 id="new-agent-teams" className="text-sm font-semibold">
                {tr('dialog.wholeTeam')}
              </h3>
              <p className="text-xs text-muted">{tr('dialog.wholeTeamHelp')}</p>
            </div>
            <ul className="grid gap-2 sm:grid-cols-2" onKeyDown={onGridKeyDown}>
              {teams.map((t) => (
                <li key={t.id}>
                  <button type="button" data-pick onClick={() => onPick({ kind: 'team', id: t.id })} className={cn(CARD, 'border-border-faint')}>
                    <span className="min-w-0 flex-1 space-y-2">
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{t.name}</span>
                        <span className="text-xs text-muted tabular-nums">{tr('dialog.agentCount', { count: t.agents.length })}</span>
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
          {tr('templates.lookingElse')}
          <Link to="/marketplace" search={{ tab: 'agent' }} onClick={onClose} className="inline-flex items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
            {tr('templates.more')} <ArrowRight className="size-3.5" />
          </Link>
        </p>
      </div>
    </Dialog>
  );
}

function TemplatePickCard({ item, detail, inTeam, onPick }: { item: CatalogItemView; detail: CatalogItemDetail | null; inTeam: boolean; onPick: () => void }) {
  const t = detail ? templateFields(detail) : null;
  return (
    <button type="button" data-pick onClick={onPick} className={cn(CARD, 'border-border-faint')}>
      <AgentAvatar agent={{ name: item.name, avatar: t?.avatar ?? item.icon, status: 'idle', slug: item.slug }} size="md" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-semibold">{item.name}</span>
          {inTeam && <Badge tone="success">{tr('dialog.inTeamBadge')}</Badge>}
        </span>
        <span className="line-clamp-2 text-xs text-pretty text-muted">{t?.role || item.description}</span>
      </span>
    </button>
  );
}

/** The plush mascots (stored as the emoji they ship with, so the avatar resolves to the art). */
const MASCOT_CHOICES: { avatar: string; label: string }[] = [
  {
    avatar: '🐝',
    get label() {
      return tr('dialog.bee');
    },
  },
  ...Object.entries(CATALOG_MASCOTS).map(([slug, avatar]) => ({ avatar, label: slug })),
];

function TemplateCustomize({ slug, onBack, onClose, onCreate, busy }: { slug: string; onBack: () => void; onClose: () => void; onCreate: (v: AgentFormValues, copy: boolean) => void; busy: boolean }) {
  const item = useCatalogItem('agent', slug);
  const agents = useAgents();
  // PLQ-629: the team already has this agent: open it, or make another copy only when asked for
  const [copy, setCopy] = useState(false);
  const existing = agentFromTemplate(agents.data ?? [], slug);
  if (item.isLoading || !item.data || agents.isLoading) {
    return (
      <Dialog open onClose={onClose} size="md" title={tr('dialog.customize')}>
        {item.isError || (!item.isLoading && !item.data) ? (
          <EmptyState
            size="sm"
            title={tr('template.notFound')}
            description={item.error ? (item.error as Error).message : tr('template.notInCatalog', { slug })}
            action={<Button onClick={onBack}>{tr('otherTemplates')}</Button>}
          />
        ) : (
          <Spinner className="mx-auto my-10 size-6" />
        )}
      </Dialog>
    );
  }
  if (existing && !copy) return <AlreadyInTeamStep agent={existing} onCopy={() => setCopy(true)} onBack={onBack} onClose={onClose} />;
  return <CustomizeStep template={item.data} initial={valuesFromTemplate(item.data)} onBack={onBack} onClose={onClose} onCreate={(v) => onCreate(v, existing !== null)} busy={busy} />;
}

/** PLQ-629: picking a template the team already has opens that agent; a second copy is a deliberate choice. */
function AlreadyInTeamStep({ agent, onCopy, onBack, onClose }: { agent: AgentDetails; onCopy: () => void; onBack: () => void; onClose: () => void }) {
  const navigate = useNavigate();
  const open = () => {
    void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } });
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="md"
      title={tr('dialog.alreadyTitle', { name: agent.name })}
      description={tr('dialog.alreadyHelp', { slug: agent.slug })}
      footer={
        <>
          <Button variant="ghost" className="mr-auto max-sm:order-last max-sm:mr-0 max-sm:w-full" onClick={onBack}>
            {tr('back')}
          </Button>
          <Button variant="outline" className="max-sm:flex-1" icon={<Copy className="size-4" />} onClick={onCopy}>
            {tr('dialog.createCopy')}
          </Button>
          <Button variant="primary" className="max-sm:flex-1" icon={<ArrowRight className="size-4" />} onClick={open} data-autofocus>
            {tr('dialog.openExisting', { name: agent.name })}
          </Button>
        </>
      }
    >
      <div className="flex items-center gap-3 rounded-xl bg-fill px-4 py-3">
        <AgentAvatar agent={agent} size="md" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{agent.name}</span>
          <span className="block truncate text-xs text-muted">@{agent.slug}</span>
        </span>
        <Badge tone="success">{tr('dialog.inTeamBadge')}</Badge>
      </div>
    </Dialog>
  );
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
  const providers = options.data?.providers ?? [];
  // the provider picker appears once a second provider (Codex) is installed
  const choosable = providers.filter((p) => p.available && p.installed !== false);
  const missing = template ? missingDependencies(template.dependencies.filter((d) => d.kind !== 'agent')) : [];
  const shuffle = () => {
    const others = MASCOT_CHOICES.filter((m) => m.avatar !== v.avatar);
    set('avatar', others[Math.floor(Math.random() * others.length)]!.avatar);
  };
  const submit = () => {
    if (!v.name.trim()) {
      setNameError(tr('save.nameRequired'));
      return;
    }
    // "one sentence" doubles as the team-facing description of an agent made from scratch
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
      title={template ? tr('dialog.customizeTemplate', { name: template.name }) : tr('dialog.newBlank')}
      description={tr('dialog.customizeHelp')}
      footer={
        <>
          <Button variant="ghost" className="mr-auto max-sm:order-last max-sm:mr-0 max-sm:w-full" icon={<SlidersHorizontal className="size-4" />} onClick={allSettings} disabled={busy}>
            {tr('allSettings')}
          </Button>
          <Button variant="ghost" className="max-sm:flex-1" onClick={onBack} disabled={busy}>
            {tr('back')}
          </Button>
          <Button type="submit" form={formId} variant="primary" className="max-sm:flex-1" icon={<MessageSquare className="size-4" />} loading={busy}>
            {tr('dialog.createAndWrite')}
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
          <legend className="sr-only">{tr('dialog.look')}</legend>
          <AgentAvatar agent={{ name: v.name || tr('agent'), avatar: v.avatar || null, status: 'idle', ...(template ? { slug: template.slug } : {}) }} size="xl" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{tr('dialog.look')}</span>
              <Button size="sm" variant="ghost" icon={<Shuffle className="size-3.5" />} onClick={shuffle}>
                {tr('dialog.shuffle')}
              </Button>
            </div>
            <div className="flex flex-wrap gap-1">
              {MASCOT_CHOICES.map((m) => (
                <button
                  key={m.avatar}
                  type="button"
                  aria-label={tr('dialog.mascot', { name: m.label })}
                  aria-pressed={v.avatar === m.avatar}
                  onClick={() => set('avatar', m.avatar)}
                  className={cn(
                    'grid size-10 place-items-center rounded-lg transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    v.avatar === m.avatar && 'bg-selected ring-1 ring-accent',
                  )}
                >
                  <AgentAvatar agent={{ name: m.label, avatar: m.avatar, status: 'idle' }} size="sm" />
                </button>
              ))}
            </div>
          </div>
        </fieldset>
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
        <Field label={tr('dialog.oneSentence')} help={tr('dialog.oneSentenceHelp')}>
          {(p) => <Input {...p} value={v.role} onChange={(e) => set('role', e.target.value)} placeholder={tr('dialog.rolePlaceholder')} maxLength={200} />}
        </Field>
        <ProviderModelFields
          providers={choosable.length ? choosable : providers}
          provider={v.provider}
          model={v.model}
          showProvider={choosable.length > 1}
          onChange={(patch) => setV((prev) => ({ ...prev, ...patch }))}
        />
        <NetworkAccessField compact value={v.network} onChange={(n) => set('network', n)} provider={v.provider} />
        {missing.length > 0 && (
          <p className="flex items-start gap-2 text-xs text-muted">
            <Info className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>{tr('dialog.missing', { items: missing.map((d) => d.name ?? d.slug).join(', ') })}</span>
          </p>
        )}
      </form>
    </Dialog>
  );
}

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
  onCreate: (v: NewAgentEntry[]) => Promise<void>;
  progress: { done: number; total: number } | null;
}) {
  const items = useCatalogItems('agent');
  const agents = useAgents();
  const members = team.agents.map((slug) => (items.data ?? []).find((i) => i.slug === slug)).filter((i): i is CatalogItemView => !!i);
  const details = useTemplateDetails(members);
  // PLQ-629: "in the team" = an agent made from this template exists (the dialog makes agents without
  // installing the marketplace package, so `installed` alone missed them and the team was made twice)
  const inTeam = (m: CatalogItemView) => agentFromTemplate(agents.data ?? [], m.slug) !== null;
  // a template that already is in the team starts unticked; ticking it again is a deliberate second copy
  const [skip, setSkip] = useState<Set<string> | null>(null);
  const skipped = skip ?? new Set(members.filter(inTeam).map((m) => m.slug));
  const ready = details.every((d) => d.data) && agents.isSuccess;
  const chosen = members.flatMap((m, n) => (skipped.has(m.slug) || !details[n]?.data ? [] : [{ slug: m.slug, detail: details[n]!.data, copy: inTeam(m) }]));
  const first = chosen[0]?.detail;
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
              {tr('dialog.creating', { current: Math.min(progress.done + 1, progress.total), total: progress.total })}
            </p>
          )}
          <Button variant="ghost" onClick={onBack} disabled={busy}>
            {tr('back')}
          </Button>
          <Button
            variant="primary"
            icon={<Users className="size-4" />}
            loading={busy}
            disabled={!ready || chosen.length === 0}
            onClick={() => void onCreate(chosen.map((c) => ({ values: valuesFromTemplate(c.detail), template: c.slug, copy: c.copy })))}
          >
            {chosen.length === 1 ? tr('dialog.createAgent') : tr('dialog.createTeam', { count: chosen.length })}
          </Button>
        </>
      }
    >
      {items.isLoading ? (
        <Spinner className="mx-auto my-10 size-6" />
      ) : (
        <div className="space-y-3 pt-1">
          <ul aria-label={tr('dialog.teamAgents')} className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
            {members.map((m, n) => {
              const d = details[n]?.data ?? null;
              const t = d ? templateFields(d) : null;
              const on = !skipped.has(m.slug);
              return (
                <li key={m.slug}>
                  <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-hover">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => toggle(m.slug)}
                      disabled={busy}
                      className="size-4 accent-[var(--color-accent)]"
                      aria-label={tr('dialog.add', { name: m.name })}
                    />
                    <AgentAvatar agent={{ name: m.name, avatar: t?.avatar ?? m.icon, status: 'idle', slug: m.slug }} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <span className="truncate">{m.name}</span>
                        {inTeam(m) && <Badge tone="success">{tr('dialog.inTeamBadge')}</Badge>}
                      </span>
                      <span className="block truncate text-xs text-muted">{t ? t.role || m.description : ' '}</span>
                    </span>
                    {progress && on && chosen.findIndex((c) => c.slug === m.slug) < progress.done && <Check className="size-4 text-success" aria-label={tr('dialog.created')} />}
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
        {tr('dialog.teamNote')}
        {first ? tr('dialog.startWith', { name: first }) : ''}
      </span>
    </p>
  );
}
