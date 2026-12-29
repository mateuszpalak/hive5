import { useId, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown, Gauge, ListChecks, ShieldAlert, ShieldCheck, Undo2 } from 'lucide-react';
import {
  autoDecisionsResponseSchema,
  autonomyUpdateResponseSchema,
  autonomyViewSchema,
  AUTONOMY_LEVEL_LABEL,
  type AutoDecisionEntry,
  type AutonomyLevel,
  type AutonomySetting,
  type AutonomyView,
  type Id,
  type AutonomyPlace,
  type EffectiveAutonomy,
  errorMessage,
  resolveAutonomy,
} from '@hive/contracts';
import { api, lazyRecord, useSession, type ProjectSlotProps } from '@/shell';
import { Badge, Button, cn, Dialog, HoldButton, ListEmpty, ListSection, Menu, PageHeader, SectionToolbar, Spinner, Tabs, toast, type MenuItem } from '@/ui';
import { relativeTime } from './format';
import { AgentsTabs } from './tabs';
import { InspectorFold } from './agent/InspectorFold';
import { FactChip } from './run/FactChip';
import { guardMessages } from './guard.messages';
import { COMPOSER_CHIP } from './composer-context';

const { t } = guardMessages;

const levelInfo = (level: AutonomyLevel) => ({ label: AUTONOMY_LEVEL_LABEL[level].label, title: t(`level.${level}.title`), description: t(`level.${level}.description`) });

export interface AutonomyPlaceQuery {
  projectId?: Id;
  agentId?: Id;
  channelId?: Id;
  automationId?: Id;
  runId?: Id;
}

export const autonomyKeys = {
  all: ['agents', 'autonomy'] as const,
  place: (orgId: Id, place: AutonomyPlaceQuery) => ['agents', 'autonomy', orgId, place] as const,
  decisions: (orgId: Id, today: boolean) => ['agents', 'autonomy', orgId, 'decisions', today] as const,
};

export function useAutonomy(place: AutonomyPlaceQuery, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: autonomyKeys.place(org.id, place),
    enabled,
    staleTime: 15_000,
    queryFn: () => api.get('/api/agents/autonomy', autonomyViewSchema, { query: { ...place } }),
  });
}

function useSetAutonomy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { scope: AutonomySetting['scope']; scopeId: Id; level: AutonomyLevel | null; forEveryone?: boolean }) => api.put('/api/agents/autonomy', body, autonomyUpdateResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: autonomyKeys.all }),
    onError: (err) => toast.error(t('autonomy.changeFailed'), { description: errorMessage(err) }),
  });
}

const browserTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

export function AutonomyChip({ view, className }: { view: Pick<AutonomyView, 'effective' | 'label'>; className?: string }) {
  const full = view.effective.level === 'full';
  return (
    <Badge tone={full ? 'warning' : 'neutral'} dot={false} className={cn('max-w-full', className)} title={t('autonomy.level', { level: view.label })}>
      {full ? <ShieldAlert aria-hidden className="text-muted" /> : <Gauge aria-hidden />}
      <span className="truncate">{view.label}</span>
    </Badge>
  );
}

const SCOPE_HINT: Readonly<Record<AutonomySetting['scope'], string>> = lazyRecord(['org', 'project', 'agent', 'channel', 'automation', 'run'], (s) => t(`scope.${s}`));

function heldValue(view: AutonomyView, forEveryone: boolean, userId: Id): AutonomySetting | null {
  const e = view.editable;
  if (!e) return null;
  return view.settings.find((s) => s.scope === e.scope && s.scopeId === e.scopeId && (e.personal ? s.userId === (forEveryone ? null : userId) : s.userId === null)) ?? null;
}

function inheritedValue(view: AutonomyView, everyone: boolean, userId: Id): EffectiveAutonomy {
  if (!everyone) return view.effective;
  const shared = view.settings.filter((s) => s.userId === null);
  const place = Object.fromEntries(shared.map((s) => [s.scope, s.scopeId])) as AutonomyPlace;
  return resolveAutonomy(shared, { userId, place, trusted: true });
}

function inheritedText(inherited: EffectiveAutonomy, scope: AutonomySetting['scope']): string {
  const { label } = levelInfo(inherited.level);
  if (!inherited.source) return t(`autonomy.unset.${inherited.reason === 'untrusted' ? 'untrusted' : 'default'}`, { level: label });
  return t('autonomy.unset.inherited', { level: label, from: inherited.source.scope === scope ? t('from.everyone') : t(`from.${inherited.source.scope}`) });
}

export function AutonomyPicker({ place, compact = false, className }: { place: AutonomyPlaceQuery; compact?: boolean; className?: string }) {
  const { user } = useSession();
  const query = useAutonomy(place);
  const set = useSetAutonomy();
  const [forEveryoneChoice, setForEveryone] = useState<boolean | null>(null);
  const [armedFull, setArmedFull] = useState(false);
  const group = useId();

  if (query.isLoading) return <Spinner />;
  const view = query.data;
  if (!view) return <p className="text-sm text-muted">{t('autonomy.loadFailed')}</p>;
  const e = view.editable;
  const forEveryone = forEveryoneChoice ?? (Object.keys(place).length === 0 || (!heldValue(view, false, user.id) && Boolean(heldValue(view, true, user.id))));
  const everyone = Boolean(e?.canSetForEveryone && forEveryone);
  const held = heldValue(view, everyone, user.id);
  const inherited = held ? null : inheritedValue(view, everyone, user.id);
  const isDefault = e?.scope === 'org' && inherited?.reason === 'default';

  const save = (level: AutonomyLevel | null) => {
    if (!e) return;
    set.mutate(
      { scope: e.scope, scopeId: e.scopeId, level, ...(everyone ? { forEveryone: true } : {}) },
      {
        onSuccess: ({ view: next }) => {
          setArmedFull(false);
          toast.success(level ? t('autonomy.level', { level: AUTONOMY_LEVEL_LABEL[level].label }) : t('autonomy.removed'), { description: t('autonomy.effective', { label: next.label }) });
        },
      },
    );
  };

  return (
    <div className={cn('space-y-3', className)}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">{t('autonomy.effectiveLabel')}</span>
        <AutonomyChip view={view} />
      </div>
      {!e ? (
        <p className="text-sm text-muted">{t('autonomy.locked')}</p>
      ) : (
        <>
          {compact ? (
            <CompactLevels
              levels={e.levels}
              value={armedFull ? 'full' : (held?.level ?? view.effective.level)}
              disabled={set.isPending}
              onChange={(level) => {
                if (level === held?.level) return;
                if (level === 'full') setArmedFull(true);
                else {
                  setArmedFull(false);
                  save(level);
                }
              }}
            />
          ) : (
            <fieldset className="space-y-1.5" disabled={set.isPending}>
              <legend className="sr-only">{t('autonomy.legend')}</legend>
              {e.levels.map((level) => {
                const info = levelInfo(level);
                const applies = inherited?.level === level;
                const checked = armedFull ? level === 'full' : held?.level === level || (isDefault && applies);
                return (
                  <label
                    key={level}
                    className={cn(
                      'flex min-h-control-md cursor-pointer items-start gap-2.5 rounded-lg border border-border px-3 py-2 text-sm transition-colors',
                      checked ? 'bg-surface-2' : 'hover:bg-surface-2/60',
                    )}
                  >
                    <input
                      type="radio"
                      name={`${group}-level`}
                      className="mt-0.5 size-4 shrink-0 accent-accent"
                      checked={checked}
                      onChange={() => (level === 'full' ? setArmedFull(true) : save(level))}
                      onClick={() => checked && isDefault && save(level)}
                    />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-x-2">
                        <span className="font-medium text-fg">{info.label}</span>
                        <span className="text-muted">{info.title}</span>
                        {applies && <Badge tone="tag">{isDefault ? t('autonomy.tag.default') : t('autonomy.tag.inherited')}</Badge>}
                      </span>
                      <span className="block text-xs text-muted">{info.description}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          )}
          {armedFull && held?.level !== 'full' && (
            <div className="space-y-2 rounded-lg border border-border bg-surface-2 p-3 text-sm" role="group" aria-label={t('autonomy.confirmFull')}>
              <p className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                <span>{t('autonomy.fullWarning')}</span>
              </p>
              <div className="flex flex-wrap gap-2">
                <HoldButton size="sm" variant="primary" hint={t('autonomy.holdFull')} confirmLabel={t('autonomy.turnOnFull')} loading={set.isPending} onConfirm={() => save('full')}>
                  {t('autonomy.holdFull')}
                </HoldButton>
                <Button size="sm" variant="ghost" onClick={() => setArmedFull(false)}>
                  {t('cancel')}
                </Button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {held && (
              <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} loading={set.isPending && set.variables?.level === null} onClick={() => save(null)}>
                {e.scope === 'org' && everyone ? t('autonomy.useDefault') : t('autonomy.inherit')}
              </Button>
            )}
            {e.canSetForEveryone && (
              <label className="flex min-h-control-sm cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={forEveryone} onChange={(ev) => setForEveryone(ev.target.checked)} />
                {t('autonomy.everyone')}
              </label>
            )}
          </div>
          <p className={cn('text-xs', compact ? 'text-subtle' : 'text-muted')}>
            {inherited && `${inheritedText(inherited, e.scope)} `}
            {SCOPE_HINT[e.scope]} {e.personal && !everyone ? t('autonomy.personal') : ''} {compact ? '' : t('autonomy.blocks')}
          </p>
        </>
      )}
    </div>
  );
}

function CompactLevels({ levels, value, disabled, onChange }: { levels: readonly AutonomyLevel[]; value: AutonomyLevel; disabled: boolean; onChange: (level: AutonomyLevel) => void }) {
  const shown = levels.includes(value) ? value : levels[0];
  if (!shown) return null;
  return (
    <div className={cn('space-y-1.5', disabled && 'pointer-events-none opacity-60')} aria-busy={disabled || undefined}>
      <Tabs
        variant="segmented"
        className="w-full [&>button]:flex-1 [&>button]:justify-center"
        value={shown}
        onChange={onChange}
        items={levels.map((level) => ({ id: level, label: levelInfo(level).label }))}
      />
      <p className="text-small text-muted">
        <span className="text-ink">{levelInfo(shown).title}.</span> {levelInfo(shown).description}
      </p>
    </div>
  );
}

export function AutonomyCard({ place, description }: { place: AutonomyPlaceQuery; description: string }) {
  const { data, isError } = useAutonomy(place);
  return (
    <InspectorFold title={t('autonomy.title')} help={description} failed={isError} summary={data && (data.effective.level === 'full' ? <AutonomyChip view={data} /> : data.label)}>
      <AutonomyPicker place={place} compact />
    </InspectorFold>
  );
}

export function AutonomyButton({ place, title, fact, chip = false, className }: { place: AutonomyPlaceQuery; title: string; fact?: string; chip?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const query = useAutonomy(place);
  if (!query.data) return null;
  const view = query.data;
  return (
    <>
      {chip ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={cn(COMPOSER_CHIP, className)}
          aria-haspopup="dialog"
          title={t('autonomy.level', { level: view.label })}
          data-testid="composer-autonomy"
        >
          {view.effective.level === 'full' ? <ShieldAlert aria-hidden /> : <Gauge aria-hidden />}
          <span className="truncate">{view.label}</span>
          <ChevronDown aria-hidden />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={cn(
            'inline-flex min-h-control-sm max-w-full items-center rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-control-md',
            className,
          )}
          aria-haspopup="dialog"
          title={fact ? t('autonomy.level', { level: view.label }) : undefined}
        >
          {fact ? (
            <FactChip label={fact} interactive>
              {view.label}
            </FactChip>
          ) : (
            <AutonomyChip view={view} />
          )}
        </button>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} title={title} description={t('autonomy.cardHelp')} size="md">
        <AutonomyPicker place={place} />
      </Dialog>
    </>
  );
}

export function OrgAutonomyCard() {
  const { org } = useSession();
  return (
    <ListSection title={t('autonomy.orgTitle')} description={t('autonomy.orgHelp', { org: org.name })}>
      <AutonomyPicker place={{}} key={org.id} />
    </ListSection>
  );
}

export type RunAutonomyChoice = AutonomyLevel | '';

export function RunAutonomyChip({ value, onChange, place }: { value: RunAutonomyChoice; onChange: (v: RunAutonomyChoice) => void; place: AutonomyPlaceQuery }) {
  const query = useAutonomy(place);
  const inherited = query.data ? query.data.label : t('autonomy.asUsual');
  const items: MenuItem[] = [
    { label: t('autonomy.runDefault', { label: inherited }), onSelect: () => onChange('') },
    { type: 'separator' },
    ...(['ask', 'auto', 'full'] as const).map((l) => ({ label: AUTONOMY_LEVEL_LABEL[l].label, hint: levelInfo(l).title, onSelect: () => onChange(l) })),
  ];
  const full = value === 'full';
  return (
    <Menu
      align="end"
      items={items}
      trigger={(p) => (
        <button
          type="button"
          {...p}
          aria-label={t('autonomy.runLabel')}
          title={t('autonomy.runLabel')}
          data-testid="start-autonomy"
          className="inline-flex min-h-control-sm max-w-full shrink-0 items-center rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-control-md"
        >
          <Badge tone={full ? 'warning' : 'neutral'} dot={false} className="max-w-full">
            {full ? <ShieldAlert aria-hidden className="text-muted" /> : <Gauge aria-hidden />}
            <span className="truncate">{value ? AUTONOMY_LEVEL_LABEL[value].label : inherited}</span>
          </Badge>
        </button>
      )}
    />
  );
}

const PAGE = 50;

export function useAutoDecisions(today: boolean) {
  const { org } = useSession();
  return useInfiniteQuery({
    queryKey: autonomyKeys.decisions(org.id, today),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const tz = browserTimeZone();
      return api.get('/api/agents/autonomy/decisions', autoDecisionsResponseSchema, {
        query: { limit: String(PAGE), ...(today ? { today: '1' } : {}), ...(pageParam ? { before: pageParam } : {}), ...(tz ? { tz } : {}) },
      });
    },
    getNextPageParam: (last) => (last.entries.length < PAGE ? null : (last.entries.at(-1)?.decidedAt ?? null)),
  });
}

export function timesLabel(n: number): string {
  return t('times', { count: n });
}

function DecisionRow({ entry }: { entry: AutoDecisionEntry }) {
  const Icon = entry.via === 'autonomy' ? ShieldCheck : ListChecks;
  return (
    <li className="flex min-h-13 min-w-0 items-center gap-3 border-b border-line py-2 last:border-b-0">
      <span className="grid size-7 shrink-0 place-items-center rounded-[7px] bg-raised text-muted">
        <Icon className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <p className="min-w-0 text-sm [overflow-wrap:anywhere] text-ink">{entry.title}</p>
          <Badge tone={entry.level === 'full' ? 'warning' : 'tag'}>{entry.via === 'autonomy' ? entry.reason : t('decided.rule', { reason: entry.reason })}</Badge>
          {entry.source && <Badge tone="tag">{entry.source}</Badge>}
        </div>
        <p className="text-small text-muted">
          {entry.agentName} · {relativeTime(entry.decidedAt)} ·{' '}
          <Link to="/agents/runs/$runId" params={{ runId: entry.runId }} className="underline decoration-line-strong underline-offset-2 hover:text-ink">
            {t('decided.openRun')}
          </Link>
        </p>
      </div>
    </li>
  );
}

export function AutoDecisionsPage() {
  const [tab, setTab] = useState<'today' | 'all'>('today');
  const query = useAutoDecisions(tab === 'today');
  const pages = query.data?.pages ?? [];
  const entries = pages.flatMap((p) => p.entries);
  const today = pages[0]?.today;
  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('decided.title')} description={t('decided.description')} />
      <AgentsTabs value="decided" />
      <SectionToolbar
        filters={
          <>
            <Tabs
              variant="segmented"
              value={tab}
              onChange={setTab}
              items={[
                { id: 'today', label: t('decided.today') },
                { id: 'all', label: t('decided.all') },
              ]}
            />
            {today && (
              <p className="ml-1 text-sm whitespace-nowrap text-muted tabular-nums" aria-live="polite">
                {t('decided.todayCount')} <span className="font-semibold text-ink">{today.count}</span> {timesLabel(today.count)}
              </p>
            )}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl p-4 sm:p-6">
          <div className="max-w-3xl space-y-3">
            {query.isLoading ? (
              <div className="grid place-items-center py-10">
                <Spinner />
              </div>
            ) : query.error ? (
              <ListEmpty>{t('decided.loadFailed')}</ListEmpty>
            ) : entries.length === 0 ? (
              <ListEmpty>{tab === 'today' ? t('decided.emptyToday') : t('decided.empty')}</ListEmpty>
            ) : (
              <ul aria-label={t('decided.list')} className="border-t border-line">
                {entries.map((e) => (
                  <DecisionRow key={e.approvalId} entry={e} />
                ))}
              </ul>
            )}
            {query.hasNextPage && (
              <Button variant="ghost" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                {t('decided.older')}
              </Button>
            )}
            <p className="border-t border-line pt-3 text-small text-muted">{t('decided.humanApprovals')}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ProjectAutonomySlot({ projectId, projectName }: ProjectSlotProps) {
  return (
    <section aria-label={t('autonomy.project')} className="space-y-2 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">{t('autonomy.title')}</h3>
      <p className="text-xs text-muted">{t('autonomy.projectHelp', { project: projectName })}</p>
      <AutonomyPicker place={{ projectId }} />
    </section>
  );
}
