import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { waitingByGroup, type DashboardData, type DashboardDecision } from '@hive/contracts';
import { isModalOpen, needsPath, openFromNeeds, queueAfter, useMediaQuery } from '@/shell';
import { cn, ErrorState, PageHeader, Spinner } from '@/ui';
import { DecisionRow, FailedRunRow, needsSummary, ToRead } from './DecisionsWidget';
import { HOME_LIST, HomeEmpty } from './HomeSection';
import { homeMessages } from './home.messages';
import { failedRuns, gateDecisionLink, splitDecisions } from './logic';
import { dashboardMessages } from './messages';
import { needsMessages } from './needs/messages';
import { NeedsDetail } from './needs/NeedsDetail';
import { needsKeyAction, neighbour, shownItem } from './needs/selection';
import { dashboardViewMessages } from './views.messages';

const SIDE_BY_SIDE_QUERY = '(min-width: 1024px)';

const linkOf = (d: DashboardDecision): string => gateDecisionLink(d) ?? d.link;

function useAskedItem(): string | null {
  const item = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['item'] });
  return typeof item === 'string' ? item : null;
}

function useKeysBefore(keys: readonly string[]): readonly string[] {
  const seen = useRef({ now: keys, before: keys });
  if (seen.current.now.join() !== keys.join()) seen.current = { now: keys, before: seen.current.now };
  return seen.current.before;
}

function useNeedsSelection(items: readonly DashboardDecision[], sideBySide: boolean) {
  const router = useRouter();
  const asked = useAskedItem();
  const keys = useMemo(() => items.map((d) => d.key), [items]);
  const keysBefore = useKeysBefore(keys);
  const selected = items.find((d) => d.key === shownItem({ asked, keys, keysBefore, sideBySide })) ?? null;
  const selectedKey = selected?.key ?? null;
  const askedIsGone = asked !== null && asked !== selectedKey;

  useEffect(() => {
    if (askedIsGone) router.history.replace(needsPath(selectedKey));
  }, [askedIsGone, selectedKey, router]);

  const show = useCallback(
    (key: string | null) => {
      const path = needsPath(key);
      if (!sideBySide && key !== null && asked === null) router.history.push(path);
      else router.history.replace(path);
    },
    [router, sideBySide, asked],
  );
  const open = useCallback((d: DashboardDecision) => openFromNeeds(router, linkOf(d), { key: d.key, queue: queueAfter(keys, d.key) }), [router, keys]);
  return { keys, selected, show, open };
}

type Selection = ReturnType<typeof useNeedsSelection>;

function useNeedsKeys({ keys, selected, show, open }: Selection, sideBySide: boolean) {
  useEffect(() => {
    const selectedKey = selected?.key ?? null;
    const moveTo = (key: string | null) => {
      if (key === null) return;
      show(key);
      const row = document.querySelector<HTMLElement>(`[data-needs-row="${CSS.escape(key)}"]`);
      row?.scrollIntoView?.({ block: 'nearest' });
      if (document.activeElement?.closest('[data-needs-row]')) row?.focus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isModalOpen()) return;
      const action = needsKeyAction(e, selectedKey);
      if (!action || (action === 'back' && (sideBySide || !selected))) return;
      e.preventDefault();
      if (action === 'back') show(null);
      else if (action === 'open') {
        if (selected) open(selected);
      } else moveTo(neighbour(keys, selectedKey, action === 'next' ? 1 : -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys, selected, show, open, sideBySide]);
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="flex items-center gap-2 pb-2 text-small font-medium text-muted">
        {title}
        <span className="font-mono text-xs text-subtle">{count}</span>
      </h2>
      <ul className={HOME_LIST}>{children}</ul>
    </section>
  );
}

function NeedsScreen({ data }: { data: DashboardData }) {
  const { t } = needsMessages.useT();
  const sideBySide = useMediaQuery(SIDE_BY_SIDE_QUERY);
  const { decide, read } = useMemo(() => splitDecisions(data.decisions), [data.decisions]);
  const groups = useMemo(() => waitingByGroup(data.decisions), [data.decisions]);
  const failed = useMemo(() => failedRuns(data.activity), [data.activity]);
  const selection = useNeedsSelection(decide, sideBySide);
  useNeedsKeys(selection, sideBySide);
  const { keys, selected, show, open } = selection;
  const detailsOnly = !sideBySide && selected !== null;
  return (
    <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section aria-label={t('list')} className={cn('min-h-0 overflow-y-auto pb-10', detailsOnly && 'hidden')}>
        <PageHeader title={dashboardViewMessages.t('needs')} />
        <div className="space-y-6 px-4 sm:px-6">
          {decide.length + failed.length > 0 ? (
            <p className="text-sm text-muted">
              {needsSummary(decide.length, failed.length)}
              {decide.length > 1 && <span className="block text-small text-subtle">{t('order')}</span>}
            </p>
          ) : (
            <HomeEmpty>{homeMessages.t('needs.nothing')}</HomeEmpty>
          )}
          {groups.map(({ group, items }) => (
            <Group key={group} title={t(`group.${group}`)} count={items.length}>
              {items.map((d) => (
                <DecisionRow key={d.key} d={d} choice={{ selected: d.key === selected?.key, onSelect: () => show(d.key), onOpen: () => open(d) }} />
              ))}
            </Group>
          ))}
          {failed.length > 0 && (
            <Group title={t('failed')} count={failed.length}>
              {failed.map((r) => (
                <FailedRunRow key={r.key} r={r} />
              ))}
            </Group>
          )}
          {read.length > 0 && <ToRead items={read} />}
        </div>
      </section>
      {(sideBySide || selected) && (
        <section key={selected?.key} aria-label={t('details')} className="min-h-0 overflow-y-auto lg:border-l lg:border-line">
          {selected ? (
            <NeedsDetail
              decision={selected}
              at={keys.indexOf(selected.key) + 1}
              total={keys.length}
              onBack={() => show(null)}
              onMove={(delta) => show(neighbour(keys, selected.key, delta) ?? selected.key)}
              onOpen={() => open(selected)}
            />
          ) : (
            <p className="p-10 text-center text-sm text-muted">{decide.length ? t('pick') : homeMessages.t('needs.nothing')}</p>
          )}
        </section>
      )}
    </div>
  );
}

export function NeedsView({ data, error, onRetry }: { data: DashboardData | undefined; error: unknown; onRetry: () => void }) {
  if (data) return <NeedsScreen data={data} />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <PageHeader title={dashboardViewMessages.t('needs')} />
      {error ? (
        <ErrorState title={dashboardMessages.t('page.loadFailed')} error={error} onRetry={onRetry} />
      ) : (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      )}
    </div>
  );
}
