import { useId, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Gauge, ShieldAlert, ShieldCheck, Sparkles, Undo2 } from 'lucide-react';
import { AUTONOMY_LEVEL_LABEL, type AutoDecisionEntry, type AutoDecisionsResponse, type AutonomyLevel, type AutonomySetting, type AutonomyView, type Id } from '@hive/contracts';
import { api, useServerCapability, useSession, type ChannelSlotProps, type ProjectSlotProps } from '@/shell';
import { Badge, Button, Card, CardHeader, cn, Dialog, Disclosure, HoldButton, PageHeader, Select, Spinner, Tabs, toast } from '@/ui';
import { relativeTime } from './format';

/**
 * PLQ-430 autonomy levels in the UI: the effective level with where it comes from ("Auto · from
 * projektu Hive5”), the picker (agent page, project settings, channel header, run page, the org
 * default in Settings), the level of a single run when starting it, and the "What Hive5 decided for
 * Ciebie” log. Full needs press-and-hold and shows a warning chip while active (DESIGN.md: amber is
 * only for "waiting for a person", so this is `tone="warning"`).
 */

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

export function useAutonomySupported(): boolean {
  return useServerCapability('autonomy-levels') !== false;
}

export function useAutonomy(place: AutonomyPlaceQuery, enabled = true) {
  const { org } = useSession();
  const supported = useAutonomySupported();
  return useQuery({
    queryKey: autonomyKeys.place(org.id, place),
    enabled: enabled && supported,
    staleTime: 15_000,
    queryFn: () => api.get<AutonomyView>('/api/agents/autonomy', { query: { ...place } }),
  });
}

function useSetAutonomy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { scope: AutonomySetting['scope']; scopeId: Id; level: AutonomyLevel | null; forEveryone?: boolean }) =>
      api.put<{ setting: AutonomySetting | null; view: AutonomyView }>('/api/agents/autonomy', body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: autonomyKeys.all }),
    onError: (err) => toast.error('Nie udało się zmienić poziomu autonomii', { description: (err as Error).message }),
  });
}

const browserTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

// ---- chip --------------------------------------------------------------------------------------

/** "Auto · from project Hive5": Full is a warning chip (an agent acts without asking). */
export function AutonomyChip({ view, className }: { view: Pick<AutonomyView, 'effective' | 'label'>; className?: string }) {
  const full = view.effective.level === 'full';
  return (
    <Badge tone={full ? 'warning' : 'neutral'} dot={false} className={cn('max-w-full', className)} title={`Poziom autonomii: ${view.label}`}>
      {full ? <ShieldAlert aria-hidden className="text-muted" /> : <Gauge aria-hidden />}
      <span className="truncate">{view.label}</span>
    </Badge>
  );
}

// ---- picker ------------------------------------------------------------------------------------

const SCOPE_HINT: Record<AutonomySetting['scope'], string> = {
  org: 'Domyślny poziom dla całej organizacji. Pełnej autonomii (Full) nie da się ustawić dla wszystkich naraz.',
  project: 'Dotyczy agentów pracujących w tym projekcie, chyba że agent, kanał albo przebieg mają własny poziom.',
  agent: 'Dotyczy przebiegów tego agenta, chyba że kanał albo przebieg mają własny poziom.',
  channel: 'Dotyczy agentów wołanych na tym kanale, chyba że przebieg ma własny poziom.',
  automation: 'Przebiegi automatyzacji nie są uruchamiane przez człowieka: bez tego ustawienia zawsze pytają.',
  run: 'Dotyczy tylko tego przebiegu — kolejne prośby o zgodę od razu.',
};

/** The value the viewer holds at the editable scope (own, or the admin's for everyone). */
function heldValue(view: AutonomyView, forEveryone: boolean, userId: Id): AutonomySetting | null {
  const e = view.editable;
  if (!e) return null;
  return view.settings.find((s) => s.scope === e.scope && s.scopeId === e.scopeId && (e.personal ? s.userId === (forEveryone ? null : userId) : s.userId === null)) ?? null;
}

/**
 * The level picker of one place: the effective level, then Ask / Auto / Full (Full only after
 * press-and-hold) and "Inherit" to remove the value. Admins may also set the value for everyone.
 */
export function AutonomyPicker({ place, className }: { place: AutonomyPlaceQuery; className?: string }) {
  const { user } = useSession();
  const query = useAutonomy(place);
  const set = useSetAutonomy();
  // null = not chosen yet: the org card (no place) is the org default, and an admin who has no own
  // value where an everyone-value exists edits that one — otherwise their own
  const [forEveryoneChoice, setForEveryone] = useState<boolean | null>(null);
  const [armedFull, setArmedFull] = useState(false);
  const group = useId();

  if (query.isLoading) return <Spinner />;
  const view = query.data;
  if (!view) return <p className="text-sm text-muted">Nie udało się wczytać poziomu autonomii.</p>;
  const e = view.editable;
  const forEveryone = forEveryoneChoice ?? (Object.keys(place).length === 0 || (!heldValue(view, false, user.id) && Boolean(heldValue(view, true, user.id))));
  const everyone = Boolean(e?.canSetForEveryone && forEveryone);
  const held = heldValue(view, everyone, user.id);

  const save = (level: AutonomyLevel | null) => {
    if (!e) return;
    set.mutate(
      { scope: e.scope, scopeId: e.scopeId, level, ...(everyone ? { forEveryone: true } : {}) },
      {
        onSuccess: ({ view: next }) => {
          setArmedFull(false);
          toast.success(level ? `Poziom autonomii: ${AUTONOMY_LEVEL_LABEL[level].label}` : 'Usunięto ustawienie', { description: `Obowiązuje: ${next.label}` });
        },
      },
    );
  };

  return (
    <div className={cn('space-y-3', className)}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Obowiązuje:</span>
        <AutonomyChip view={view} />
      </div>
      {!e ? (
        <p className="text-sm text-muted">Tego poziomu nie możesz tu zmienić.</p>
      ) : (
        <>
          <fieldset className="space-y-1.5" disabled={set.isPending}>
            <legend className="sr-only">Poziom autonomii</legend>
            {e.levels.map((level) => {
              const info = AUTONOMY_LEVEL_LABEL[level];
              const checked = held?.level === level || (level === 'full' && armedFull);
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
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-x-2">
                      <span className="font-medium text-fg">{info.label}</span>
                      <span className="text-muted">{info.title}</span>
                    </span>
                    <span className="block text-xs text-muted">{info.description}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          {armedFull && held?.level !== 'full' && (
            <div className="space-y-2 rounded-lg border border-border bg-surface-2 p-3 text-sm" role="group" aria-label="Potwierdź pełną autonomię">
              <p className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                <span>Agent przestanie pytać o polecenia, pliki i narzędzia. Każdą taką decyzję zobaczysz w „Co Hive5 zdecydował za Ciebie”.</span>
              </p>
              <div className="flex flex-wrap gap-2">
                <HoldButton size="sm" variant="primary" hint="Przytrzymaj, aby włączyć Full" confirmLabel="Włącz Full" loading={set.isPending} onConfirm={() => save('full')}>
                  Przytrzymaj, aby włączyć Full
                </HoldButton>
                <Button size="sm" variant="ghost" onClick={() => setArmedFull(false)}>
                  Anuluj
                </Button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {held && (
              <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} loading={set.isPending && set.variables?.level === null} onClick={() => save(null)}>
                Dziedzicz
              </Button>
            )}
            {e.canSetForEveryone && (
              <label className="flex min-h-control-sm cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={forEveryone} onChange={(ev) => setForEveryone(ev.target.checked)} />
                Dla wszystkich osób
              </label>
            )}
          </div>
          <p className="text-xs text-muted">
            {held ? '' : 'Brak ustawienia w tym miejscu — obowiązuje poziom z szerszego zakresu. '}
            {SCOPE_HINT[e.scope]} {e.personal && !everyone ? 'Ustawiasz poziom dla swoich przebiegów.' : ''} Blokady (wysokie ryzyko, uprawnienia administratora, sekrety z siecią, pliki poza
            katalogiem roboczym) zawsze czekają na człowieka.
          </p>
        </>
      )}
    </div>
  );
}

/** A card with the picker (agent page, project settings, Settings › Agent autonomy). */
export function AutonomyCard({ place, title = 'Poziom autonomii', description }: { place: AutonomyPlaceQuery; title?: string; description?: string }) {
  if (!useAutonomySupported()) return null;
  return (
    <Card>
      <CardHeader title={title} description={description ?? 'Ile agent może rozstrzygnąć sam, gdy operacja wymaga zgody.'} />
      <div className="px-4 pb-4">
        <AutonomyPicker place={place} />
      </div>
    </Card>
  );
}

/** The effective level as a button that opens the picker (channel header, run page). */
export function AutonomyButton({ place, title }: { place: AutonomyPlaceQuery; title: string }) {
  const [open, setOpen] = useState(false);
  const query = useAutonomy(place);
  if (!useAutonomySupported() || !query.data) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-control-sm max-w-full items-center rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-control-md"
        aria-haspopup="dialog"
      >
        <AutonomyChip view={query.data} />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} description="Ile agent może rozstrzygnąć sam, gdy operacja wymaga zgody." size="md">
        <AutonomyPicker place={place} />
      </Dialog>
    </>
  );
}

/** Settings › Agent autonomy: the org default (admins; Ask or Auto). */
export function OrgAutonomyCard() {
  const { org } = useSession();
  if (!useAutonomySupported()) return null;
  return <AutonomyCard place={{}} title="Poziom autonomii organizacji" description={`Domyślny poziom w ${org.name}. Projekty, agenci, kanały i przebiegi mogą mieć własny.`} key={org.id} />;
}

// ---- the level of one run when starting it ------------------------------------------------------

/** `''` = the inherited level */
export type RunAutonomyChoice = AutonomyLevel | '';

export function RunAutonomySelect({ value, onChange, place }: { value: RunAutonomyChoice; onChange: (v: RunAutonomyChoice) => void; place: AutonomyPlaceQuery }) {
  const query = useAutonomy(place);
  if (!useAutonomySupported()) return null;
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value as RunAutonomyChoice)} aria-label="Poziom autonomii tego przebiegu" className="w-auto max-w-full min-w-40 flex-1 sm:flex-none">
      <option value="">Autonomia: {query.data ? query.data.label : 'jak zwykle'}</option>
      {(['ask', 'auto', 'full'] as const).map((l) => (
        <option key={l} value={l}>
          Autonomia: {AUTONOMY_LEVEL_LABEL[l].label} — {AUTONOMY_LEVEL_LABEL[l].title.toLowerCase()}
        </option>
      ))}
    </Select>
  );
}

// ---- "What Hive5 decided for you" ------------------------------------------------------------

const PAGE = 50;

export function useAutoDecisions(today: boolean) {
  const { org } = useSession();
  const supported = useAutonomySupported();
  return useInfiniteQuery({
    queryKey: autonomyKeys.decisions(org.id, today),
    enabled: supported,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const tz = browserTimeZone();
      return api.get<AutoDecisionsResponse>('/api/agents/autonomy/decisions', {
        query: { limit: String(PAGE), ...(today ? { today: '1' } : {}), ...(pageParam ? { before: pageParam } : {}), ...(tz ? { tz } : {}) },
      });
    },
    getNextPageParam: (last) => (last.entries.length < PAGE ? null : (last.entries.at(-1)?.decidedAt ?? null)),
  });
}

/** Polish plural of "time": "1 raz", "3 razy", "12 razy" */
export function timesLabel(n: number): string {
  return n === 1 ? 'raz' : 'razy';
}

function DecisionRow({ entry }: { entry: AutoDecisionEntry }) {
  const Icon = entry.via === 'autonomy' ? Sparkles : ShieldCheck;
  return (
    <li className="flex min-w-0 items-start gap-3 py-2.5">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm [overflow-wrap:anywhere] text-fg">{entry.title}</p>
        <div className="flex flex-wrap items-center gap-1">
          <Badge tone={entry.level === 'full' ? 'warning' : 'neutral'}>{entry.via === 'autonomy' ? entry.reason : `reguła: ${entry.reason}`}</Badge>
          {entry.source && <Badge tone="neutral">{entry.source}</Badge>}
        </div>
        <p className="text-xs text-muted">
          {entry.agentName} · {relativeTime(entry.decidedAt)} ·{' '}
          <Link to="/agents/runs/$runId" params={{ runId: entry.runId }} className="underline decoration-border underline-offset-2 hover:text-fg">
            otwórz przebieg
          </Link>
        </p>
      </div>
    </li>
  );
}

/** /agents/decided — every tool call Hive5 allowed for me without asking, newest first. */
export function AutoDecisionsPage() {
  const [tab, setTab] = useState<'today' | 'all'>('today');
  const supported = useAutonomySupported();
  const query = useAutoDecisions(tab === 'today');
  const pages = query.data?.pages ?? [];
  const entries = pages.flatMap((p) => p.entries);
  const today = pages[0]?.today;
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
        <PageHeader title="Co Hive5 zdecydował za Ciebie" description="Na co agenci nie pytali, bo pozwalał poziom autonomii albo reguła „Zawsze pozwalaj”." />
        {!supported ? (
          <p className="text-sm text-muted">Ten serwer Hive5 nie obsługuje jeszcze poziomów autonomii.</p>
        ) : (
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
              <Tabs
                variant="pill"
                value={tab}
                onChange={setTab}
                items={[
                  { id: 'today', label: 'Dziś' },
                  { id: 'all', label: 'Wszystko' },
                ]}
              />
              {today && (
                <p className="text-sm text-muted tabular-nums" aria-live="polite">
                  Hive5 zdecydował dziś za Ciebie <span className="font-semibold text-fg">{today.count}</span> {timesLabel(today.count)}
                </p>
              )}
            </div>
            <div className="px-4 pb-3">
              {query.isLoading ? (
                <div className="py-6">
                  <Spinner />
                </div>
              ) : query.error ? (
                <p className="py-4 text-sm text-muted">Nie udało się wczytać dziennika. Spróbuj odświeżyć stronę.</p>
              ) : entries.length === 0 ? (
                <p className="py-4 text-sm text-muted">
                  {tab === 'today' ? 'Dziś agenci o wszystko pytali.' : 'Jeszcze nic. Ustaw poziom Auto albo Full u agenta, w projekcie lub na kanale, a decyzje pojawią się tutaj.'}
                </p>
              ) : (
                <ul className="divide-y divide-border" aria-label="Decyzje podjęte bez pytania">
                  {entries.map((e) => (
                    <DecisionRow key={e.approvalId} entry={e} />
                  ))}
                </ul>
              )}
              {query.hasNextPage && (
                <Button size="sm" variant="ghost" className="mt-2" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                  Pokaż starsze
                </Button>
              )}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

// ---- slots ---------------------------------------------------------------------------------------

/** `channel.header`: the channel's level as a chip; opens the picker. */
export function ChannelAutonomySlot({ channelId, channelName, archived }: ChannelSlotProps) {
  if (archived) return null;
  return <AutonomyButton place={{ channelId }} title={`Poziom autonomii na #${channelName}`} />;
}

/** `channel.options`: the channel's level in its options (right sidebar, PLQ-464); the chip says it while folded. */
export function ChannelAutonomyOptions({ channelId, archived }: ChannelSlotProps) {
  const supported = useAutonomySupported();
  const query = useAutonomy({ channelId }, supported && !archived);
  if (!supported || archived) return null;
  return (
    <Disclosure title="Poziom autonomii" trailing={query.data ? <AutonomyChip view={query.data} /> : null} storageKey="chat.options.autonomy">
      <AutonomyPicker place={{ channelId }} />
    </Disclosure>
  );
}

/** `project.settings`: the project's level in Settings → Projekty. */
export function ProjectAutonomySlot({ projectId, projectName }: ProjectSlotProps) {
  if (!useAutonomySupported()) return null;
  return (
    <section aria-label="Poziom autonomii projektu" className="space-y-2 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Poziom autonomii</h3>
      <p className="text-xs text-muted">Ile agenci mogą rozstrzygnąć sami w projekcie {projectName}, gdy operacja wymaga zgody. Zmiana zapisuje się od razu.</p>
      <AutonomyPicker place={{ projectId }} />
    </section>
  );
}
