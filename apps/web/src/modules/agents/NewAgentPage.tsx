import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Bot, Check, Download, ExternalLink, PencilLine, Plug, ScrollText, Sparkles, Store } from 'lucide-react';
import { lazyRecord, useCatalogItem, useCatalogItems, useLeaveGuard, useSession } from '@/shell';
import { Badge, Button, cn, DEFAULT_MASCOT, EmptyState, FormHeader, PageHeader, Spinner } from '@/ui';
// eslint-disable-next-line hive/module-boundaries -- the catalog agent install reuses the marketplace dependency-plan dialog; moving it behind the shell is a follow-up
import { InstallDialog } from '../marketplace/InstallDialog';
import type { CatalogItemDetail, CatalogItemView, CatalogKind, DependencyView } from '@hive/contracts';
import { AGENT_FORM_ID, AgentForm, type AgentFormStatus } from './AgentForm';
import { AgentsPage } from './AgentsPage';
import { agentKeys, useAgents } from './api';
import { AgentAvatar } from './components';
import { missingDependencies, newAgentStep, previousSearch, searchFor, takeFullFormDraft, templateFields, valuesFromTemplate, type NewAgentSearch, type NewAgentStep } from './new-agent';
import { NeedsList, useTemplateDetails } from './template-parts';
import { openNewAgent } from './team-templates';
import type { AgentDetails } from './types';
import { formMessages } from './form.messages';

const { t: tr, rich } = formMessages;

const STEP_TEXT: Readonly<Record<NewAgentStep, string>> = lazyRecord(['choose', 'gallery', 'template', 'blank'], (s) => tr(`page.step.${s}`));

const BACK_LABEL: Readonly<Record<NewAgentStep, string>> = lazyRecord(['choose', 'gallery', 'template', 'blank'], (s) => (s === 'choose' ? '' : s === 'template' ? tr('otherTemplates') : tr('back')));

const KIND_ICON: Partial<Record<CatalogKind, ReactNode>> = { skill: <Sparkles />, app: <Plug />, agent: <Bot />, guideline: <ScrollText /> };

/**
 * /agents/new: opens the two-step "New agent" dialog over the agents list (U6); every entry point
 * (⌘K, links, empty states) keeps working. `?full=1` is the full form ("All settings").
 */
export function NewAgentRoute() {
  const search = useSearch({ strict: false }) as NewAgentSearch;
  const navigate = useNavigate();
  const full = search.full === true;
  useEffect(() => {
    if (full) return;
    openNewAgent(search.template ? { template: search.template } : search.start === 'blank' ? { start: 'blank' } : {});
    void navigate({ to: '/agents', replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full]);
  return full ? <NewAgentPage /> : <AgentsPage />;
}

/** The full form for a new agent: first from a template or from scratch (PLQ-413), then every setting. */
export function NewAgentPage() {
  const search = useSearch({ strict: false }) as NewAgentSearch;
  const navigate = useNavigate();
  const step = newAgentStep(search);
  const go = (next: NewAgentSearch) => void navigate({ to: '/agents/new', search: { ...next, full: true } });
  const back = previousSearch(step);
  // D63: the form steps (template, blank) get the form header: back / Cancel and one "Create the agent"
  const formStep = step === 'template' || step === 'blank';
  const [status, setStatus] = useState<AgentFormStatus | null>(null);
  const guard = useLeaveGuard(formStep && !!status?.dirty);
  const onSaved = (a: AgentDetails) => {
    guard.allowLeave();
    void navigate({ to: '/agents/$agentId', params: { agentId: a.id } });
  };

  return (
    <div className="flex h-full flex-col">
      {formStep ? (
        <FormHeader
          title={tr('newAgent')}
          description={STEP_TEXT[step]}
          backLabel={BACK_LABEL[step]}
          onCancel={() => go(back ?? {})}
          primary={{ label: tr('save.create'), form: AGENT_FORM_ID, loading: !!status?.pending, disabled: !status }}
        />
      ) : (
        <PageHeader width={step === 'gallery' ? 'medium' : 'narrow'} title={tr('newAgent')} description={STEP_TEXT[step]} />
      )}
      <div className="flex-1 overflow-y-auto">
        <div className={cn('mx-auto w-full px-4 pt-4 pb-6 sm:px-6 sm:pt-6', step === 'gallery' ? 'max-w-5xl' : 'max-w-3xl')}>
          {back && !formStep && (
            <Button variant="ghost" size="sm" className="-ml-2 mb-3" icon={<ArrowLeft className="size-4" />} onClick={() => go(back)}>
              {BACK_LABEL[step]}
            </Button>
          )}
          {step === 'choose' && <StartChooser onPick={(s) => go(searchFor(s))} />}
          {step === 'gallery' && <TemplateGallery onPick={(slug) => go(searchFor('template', slug))} />}
          {step === 'template' && search.template && <TemplateReview key={search.template} slug={search.template} onSaved={onSaved} onStatus={setStatus} />}
          {step === 'blank' && <BlankForm onSaved={onSaved} onStatus={setStatus} />}
        </div>
      </div>
      {guard.dialog}
    </div>
  );
}

function BlankForm({ onSaved, onStatus }: { onSaved: (a: AgentDetails) => void; onStatus: (s: AgentFormStatus) => void }) {
  const [draft] = useState(() => takeFullFormDraft(null));
  return <AgentForm id={AGENT_FORM_ID} {...(draft ? { initial: draft } : {})} onSaved={onSaved} onStatus={onStatus} />;
}

/** Three catalog mascots peeking out of the "From a template" option. */
const PREVIEW_MASCOTS = ['code-reviewer', 'product-discovery', 'bug-triager'];

function StartChooser({ onPick }: { onPick: (step: 'gallery' | 'blank') => void }) {
  const items = useCatalogItems('agent');
  const count = items.data?.length;
  return (
    <div role="group" aria-label={tr('page.howToStart')} className="grid gap-3 sm:grid-cols-2">
      <StartOption
        title={tr('page.fromTemplate')}
        description={tr('page.fromTemplateHelp')}
        meta={count ? tr('page.templateCount', { count }) : tr('page.catalog')}
        onClick={() => onPick('gallery')}
        art={
          <span className="flex -space-x-3" aria-hidden>
            {PREVIEW_MASCOTS.map((slug, i) => (
              <img
                key={slug}
                src={`/mascots/${slug}.webp`}
                alt=""
                draggable={false}
                className={cn('size-14 object-contain drop-shadow-[0_2px_3px_rgb(120_53_15/0.25)] select-none', i === 1 && '-translate-y-1.5')}
              />
            ))}
          </span>
        }
        autoFocus
      />
      <StartOption
        title={tr('page.blank')}
        description={tr('page.blankHelp')}
        meta={tr('page.fullControl')}
        onClick={() => onPick('blank')}
        art={
          <span className="relative flex items-end" aria-hidden>
            <img src={DEFAULT_MASCOT} alt="" draggable={false} className="size-14 object-contain opacity-90 drop-shadow-[0_2px_3px_rgb(120_53_15/0.25)] select-none" />
            <PencilLine className="mb-1 -ml-1 size-5 text-muted" />
          </span>
        }
      />
    </div>
  );
}

function StartOption({ title, description, meta, art, onClick, autoFocus }: { title: string; description: string; meta: string; art: ReactNode; onClick: () => void; autoFocus?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      autoFocus={autoFocus}
      className="group flex h-full flex-col gap-4 rounded-xl border border-border bg-surface p-5 text-left shadow-[0_1px_2px_rgb(28_25_20/0.05)] transition-[border-color,background-color,box-shadow] duration-200 ease-out hover:border-accent/70 hover:bg-accent-soft/25 hover:shadow-[0_6px_18px_-8px_rgb(120_53_15/0.35)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg focus-visible:outline-none"
    >
      <span className="flex h-16 items-end">{art}</span>
      <span className="space-y-1">
        <span className="block font-display text-lg font-bold">{title}</span>
        <span className="block text-sm text-pretty text-muted">{description}</span>
      </span>
      <span className="mt-auto flex items-center justify-between gap-2 text-xs text-muted">
        {meta}
        <ArrowRight className="size-4 text-subtle transition-transform duration-200 ease-out group-hover:translate-x-0.5 group-hover:text-accent-hover" />
      </span>
    </button>
  );
}

function TemplateGallery({ onPick }: { onPick: (slug: string) => void }) {
  const items = useCatalogItems('agent');
  const list = items.data ?? [];
  const details = useTemplateDetails(list);
  if (items.isLoading) return <Spinner className="mx-auto my-12 size-6" />;
  if (items.isError) return <EmptyState icon={<Bot />} title={tr('templates.loadFailed')} description={(items.error as Error).message} />;
  if (list.length === 0) {
    return (
      <EmptyState
        icon={<Store />}
        title={tr('templates.empty')}
        description={tr('templates.emptyHint')}
        action={
          <Link to="/marketplace" search={{ tab: 'agent' }} className="text-sm font-medium text-link hover:text-link-hover hover:underline">
            {tr('templates.openMarketplace')}
          </Link>
        }
      />
    );
  }
  return (
    <div className="space-y-4">
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={tr('templates.label')}>
        {list.map((item, i) => (
          <li key={item.slug}>
            <TemplateCard item={item} detail={details[i]?.data ?? null} onPick={() => onPick(item.slug)} autoFocus={i === 0} />
          </li>
        ))}
      </ul>
      <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
        {tr('templates.lookingElse')}
        <Link to="/marketplace" search={{ tab: 'agent' }} className="inline-flex items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
          {tr('templates.more')} <ArrowRight className="size-3.5" />
        </Link>
      </p>
    </div>
  );
}

function TemplateCard({ item, detail, onPick, autoFocus }: { item: CatalogItemView; detail: CatalogItemDetail | null; onPick: () => void; autoFocus?: boolean }) {
  const t = detail ? templateFields(detail) : null;
  return (
    <button
      type="button"
      onClick={onPick}
      autoFocus={autoFocus}
      className="group flex h-full w-full flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-left transition-[border-color,background-color,box-shadow] duration-200 ease-out hover:border-accent/70 hover:bg-accent-soft/25 hover:shadow-[0_6px_18px_-8px_rgb(120_53_15/0.35)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg focus-visible:outline-none"
    >
      <span className="flex items-start gap-3">
        <AgentAvatar agent={{ name: item.name, avatar: t?.avatar ?? item.icon, status: 'idle', slug: item.slug }} size="lg" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{item.name}</span>
          <span className="block truncate text-sm text-muted">{t ? t.role || tr('agent') : ' '}</span>
        </span>
      </span>
      <span className="line-clamp-3 text-sm text-pretty text-muted">{item.description}</span>
      <span className="mt-auto">
        {t && detail ? (
          <NeedsList skills={t.skills} apps={t.apps} permissions={t.permissions} missing={missingDependencies(detail.dependencies).length} inTeam={!!item.installed} />
        ) : (
          <span className="block h-5 w-2/3 animate-pulse rounded bg-surface-2" />
        )}
      </span>
    </button>
  );
}

function DependencyRow({ dep, canInstall, onInstall }: { dep: DependencyView; canInstall: boolean; onInstall: () => void }) {
  const installed = dep.installedVersion !== null;
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-surface-2 text-muted [&>svg]:size-4">{KIND_ICON[dep.kind] ?? <Sparkles />}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{dep.name ?? dep.slug}</span>
        <span className="block truncate text-xs text-muted">{dep.kind === 'app' ? tr('dep.app') : dep.kind === 'skill' ? tr('dep.skill') : dep.kind}</span>
      </span>
      {installed ? (
        <span className="inline-flex items-center gap-1 text-xs text-success">
          <Check className="size-3.5" /> {tr('dep.installed')}
        </span>
      ) : !dep.available ? (
        <Badge tone="danger">{tr('dep.unavailable')}</Badge>
      ) : canInstall ? (
        <Button size="sm" variant="outline" icon={<Download className="size-3.5" />} onClick={onInstall}>
          {tr('dep.install')}
        </Button>
      ) : (
        <Badge tone="warning">{tr('dep.notInstalled')}</Badge>
      )}
    </li>
  );
}

function TemplateReview({ slug, onSaved, onStatus }: { slug: string; onSaved: (a: AgentDetails) => void; onStatus: (s: AgentFormStatus) => void }) {
  const { org, hasRole } = useSession();
  const qc = useQueryClient();
  const item = useCatalogItem('agent', slug);
  const agents = useAgents();
  const [installing, setInstalling] = useState<DependencyView | null>(null);
  // "All settings" in the dialog carries what was already typed there
  const [draft] = useState(() => takeFullFormDraft(slug));
  const isAdmin = hasRole('admin');

  if (item.isLoading) return <Spinner className="mx-auto my-12 size-6" />;
  if (item.isError || !item.data) {
    return <EmptyState icon={<Bot />} title={tr('template.notFound')} description={item.error ? (item.error as Error).message : tr('template.notInCatalog', { slug })} />;
  }
  const detail = item.data;
  const t = templateFields(detail);
  const deps = detail.dependencies.filter((d) => d.kind !== 'agent');
  const missing = missingDependencies(deps);
  const existing = (agents.data ?? []).find((a) => a.source === 'marketplace' && a.sourceSlug === slug);

  return (
    <div className="space-y-4">
      <section aria-label={tr('template.label')} className="rounded-xl border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <AgentAvatar agent={{ name: detail.name, avatar: t.avatar, status: 'idle', slug }} size="xl" />
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="font-display text-lg font-bold">{detail.name}</h2>
            {t.role && <p className="text-sm">{t.role}</p>}
            <p className="text-xs text-muted">
              {tr('template.from', { author: detail.author, version: detail.version })}{' '}
              <Link to="/marketplace/item/$kind/$slug" params={{ kind: 'agent', slug }} className="inline-flex items-center gap-0.5 text-link underline-offset-2 hover:text-link-hover hover:underline">
                {tr('details')} <ExternalLink className="size-3" />
              </Link>
            </p>
          </div>
        </div>
        {existing && (
          <p className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
            {rich('template.existing', {
              agent: (
                <Link to="/agents/$agentId" params={{ agentId: existing.id }} className="font-medium text-link hover:underline">
                  {existing.name}
                </Link>
              ),
            })}
          </p>
        )}
        {deps.length > 0 && (
          <div className="mt-4 space-y-2">
            <h3 className="text-sm font-semibold">{tr('template.needs')}</h3>
            <ul className="divide-y divide-border rounded-lg border border-border" aria-label={tr('template.needsLabel')}>
              {deps.map((d) => (
                <DependencyRow key={`${d.kind}:${d.slug}`} dep={d} canInstall={isAdmin} onInstall={() => setInstalling(d)} />
              ))}
            </ul>
            {missing.length > 0 && <p className="text-xs text-muted">{isAdmin ? tr('template.missingAdmin') : tr('template.missingMember')}</p>}
          </div>
        )}
      </section>

      <AgentForm id={AGENT_FORM_ID} initial={draft ?? valuesFromTemplate(detail)} onSaved={onSaved} onStatus={onStatus} />

      {installing && (
        <InstallDialog
          open
          onClose={() => setInstalling(null)}
          kind={installing.kind}
          slug={installing.slug}
          name={installing.name ?? installing.slug}
          mode="install"
          onDone={() => void qc.invalidateQueries({ queryKey: agentKeys.options(org.id) })}
        />
      )}
    </div>
  );
}
