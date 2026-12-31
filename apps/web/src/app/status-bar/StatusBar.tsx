import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from '@tanstack/react-router';
import { Check } from 'lucide-react';
import { errorMessage } from '@hive/contracts';
import { useWsStatus } from '@/lib/hooks';
import { useContractState, type ContractState } from '@/lib/server-contract';
import { platform } from '@/platform';
import { cn, MENU_LABEL, MENU_ROW, MENU_SEPARATOR, MENU_SURFACE, toast, usePresence, type Presence } from '@/ui';
import { useSession } from '../session';
import { useAppVersion, useBrowserOnline, useCodeSync, useHostMetrics, useLocalDeviceId, useMachinesLoad, useServerHealth, useStatusDashboard } from './data';
import { agentsSummary, announcements, barLimits, batteryTone, CONNECTION_LABEL, connectionState, contractSummary, LIMIT_TONE, worthShowing, type ConnectionState, type Watched } from './format';
import { availableItems, readStatusBar, resolveStatusBar, withItem, withVisible, type StatusBarItemId, type StatusBarSettings } from './settings';
import { statusBarMessages } from './messages';
import { BarItem, BarLayout, BarMeter, BarTitle, WARN_INK, type BarVariant } from './BarItem';
import { LimitsCard } from './LimitsCard';
import { LoadItem } from './LoadItem';

const DOT: Record<ConnectionState, string> = { online: 'bg-success', connecting: 'bg-status-blocked', offline: 'bg-danger' };

export const SETTINGS_LINK = '/settings?tab=app';

function LimitsItem({ limits, loading }: { limits: ReturnType<typeof barLimits>; loading: boolean }) {
  const { t } = statusBarMessages;
  const inMenu = useContext(BarLayout) === 'menu';
  const tip = limits.length ? <LimitsCard limits={limits} /> : t('limits.tipUnknown');
  const label = limits.length ? t('limits.label', { lines: limits.map((l) => l.description).join('. ') }) : t('limits.labelUnknown');
  const measured = worthShowing(limits.flatMap((l) => (l.used === null ? [] : [{ ...l, percent: l.used, tone: LIMIT_TONE[l.level] }])));
  return (
    <BarItem item="limits" label={label} tip={tip} to="/settings?tab=ai-accounts">
      {measured.length === 0 ? (
        <span>{loading ? t('limits.loading') : t('limits.unknown')}</span>
      ) : (
        <>
          <BarTitle>{t('limits.short')}</BarTitle>
          {measured.map((l) => (
            <BarMeter key={l.id} label={inMenu ? t('limits.inMenu', { name: l.short }) : l.short} percent={l.percent} tone={l.tone} level={l.level} />
          ))}
        </>
      )}
    </BarItem>
  );
}

function AgentsItem({ summary, projectName }: { summary: ReturnType<typeof agentsSummary>; projectName: string | null }) {
  if (!summary) return null;
  const { working, blocked, decisions, autoDecided } = summary;
  const { t } = statusBarMessages;
  const workingText = working ? t('agents.agentsWorking', { count: working }) : null;
  const agentsLabel = [workingText, blocked ? t('agents.waitingForPerson', { count: blocked }) : null].filter(Boolean).join(', ');
  const autoText = autoDecided > 0 ? t('auto.label', { count: autoDecided }) : null;
  if (decisions === 0) {
    if (!workingText) return null;
    const summaryText = [agentsLabel, autoText].filter(Boolean).join('. ');
    return (
      <BarItem item="agents" label={t('agents.label', { summary: summaryText })} tip={t('agents.tip', { summary: summaryText })} to="/dashboard">
        <span className="tabular-nums">{workingText}</span>
      </BarItem>
    );
  }
  const waitingText = t('decisions.label', { count: decisions });
  const about = projectName ? t('decisions.tipProject', { project: projectName }) : t('decisions.tip');
  return (
    <BarItem item="decisions" label={waitingText} tip={[agentsLabel, autoText, about].filter(Boolean).join('\n')} to="/dashboard?tab=needs" className="font-medium text-on-waiting">
      <span className="tabular-nums">{waitingText}</span>
    </BarItem>
  );
}

function ConnectionItem({
  state,
  latencyMs,
  serverVersion,
  appVersion,
  devices,
  syncing,
  contract,
}: {
  contract: ContractState | null;
  state: ConnectionState;
  latencyMs: number | null;
  serverVersion: string | null;
  appVersion: string | null;
  devices: { online: number; total: number } | null;
  syncing: string[];
}) {
  const summary = contractSummary(contract);
  const { t } = statusBarMessages;
  const stateText = CONNECTION_LABEL[state].toLowerCase();
  const lines = [
    state === 'online' && latencyMs !== null ? t('conn.serverLatency', { state: stateText, ms: latencyMs }) : t('conn.server', { state: stateText }),
    devices && devices.total > 0 ? t('conn.devices', { online: devices.online, total: devices.total }) : null,
    syncing.length ? t('conn.indexing', { list: syncing.join(', ') }) : null,
    serverVersion ? t('conn.serverVersion', { version: serverVersion }) : null,
    appVersion ? t('conn.appVersion', { version: appVersion }) : null,
    ...summary.lines,
  ].filter(Boolean) as string[];
  return (
    <BarItem
      item="connection"
      label={t('conn.label', { lines: lines.join('. ') })}
      tip={t('conn.tip', { lines: lines.join('\n') })}
      to={SETTINGS_LINK}
      align="end"
      className={cn('gap-2', state === 'offline' && 'text-danger')}
    >
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT[state])} />
      <span>{CONNECTION_LABEL[state]}</span>
      {syncing.length > 0 && <span className="text-status-working @max-3xl:hidden">{t('conn.indexingShort')}</span>}
      {summary.short && (
        <span data-testid="contract-mismatch" className={WARN_INK}>
          {summary.short}
        </span>
      )}
    </BarItem>
  );
}

function BarMenu({
  at,
  prefs,
  onChange,
  onClose,
  presence,
}: {
  at: { x: number; y: number };
  prefs: StatusBarSettings;
  onChange: (next: StatusBarSettings) => void;
  onClose: () => void;
  presence: Presence<HTMLDivElement>;
}) {
  const router = useRouter();
  const ref = presence.ref;
  const open = presence.state === 'open';
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  const resolved = resolveStatusBar(prefs);
  const items = availableItems(platform.hostMetricsAvailable);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { offsetWidth: w, offsetHeight: h } = el;
    setPos({ left: Math.max(8, Math.min(at.x, window.innerWidth - w - 8)), top: Math.max(8, at.y - h - 4) });
    el.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
  }, [at, ref]);

  useEffect(() => {
    const onDown = (e: globalThis.MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onClose);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose, ref]);

  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
  };
  const row = cn(MENU_ROW, 'text-ink hover:bg-selected focus-visible:bg-selected');

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={statusBarMessages.t('menu.label')}
      onKeyDown={move}
      style={pos}
      data-state={presence.state}
      inert={!open}
      className={cn('fixed z-50 min-w-60 motion-pop', MENU_SURFACE)}
    >
      <div className={MENU_LABEL}>{statusBarMessages.t('menu.showOnBar')}</div>
      {items.map((it) => (
        <button key={it.id} type="button" role="menuitemcheckbox" aria-checked={resolved.items[it.id]} className={row} onClick={() => onChange(withItem(prefs, it.id, !resolved.items[it.id]))}>
          <span className="grid size-4 place-items-center [&>svg]:size-4">{resolved.items[it.id] && <Check aria-hidden />}</span>
          {it.label}
        </button>
      ))}
      <div role="separator" className={MENU_SEPARATOR} />
      <button
        type="button"
        role="menuitem"
        className={row}
        onClick={() => {
          onClose();
          onChange(withVisible(prefs, false));
          toast.info(statusBarMessages.t('menu.hidden'), { description: statusBarMessages.t('menu.hiddenBody') });
        }}
      >
        <span className="size-4" />
        {statusBarMessages.t('menu.hide')}
      </button>
      <button
        type="button"
        role="menuitem"
        className={row}
        onClick={() => {
          onClose();
          router.history.push(SETTINGS_LINK);
        }}
      >
        <span className="size-4" />
        {statusBarMessages.t('menu.settings')}
      </button>
    </div>,
    document.body,
  );
}

export function StatusBar({ variant = 'bar' }: { variant?: BarVariant }) {
  const inMenu = variant === 'menu';
  const { settings, updateSettings, project } = useSession();
  const prefs = readStatusBar(settings);
  const { visible, items } = resolveStatusBar(prefs);
  const show = (id: StatusBarItemId) => visible && items[id] && (id !== 'host' || platform.hostMetricsAvailable);

  const needsDashboard = show('limits') || show('agents') || show('connection');
  const dash = useStatusDashboard(needsDashboard);
  const host = useHostMetrics(show('host'));
  const machines = useMachinesLoad(show('machines'));
  const localDevice = useLocalDeviceId(show('host') && show('machines'));
  const health = useServerHealth(show('connection'));
  const appVersion = useAppVersion(show('connection'));
  const syncing = useCodeSync(show('connection'));
  const contract = useContractState();
  const wsStatus = useWsStatus();
  const online = useBrowserOnline();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [menuAt, setMenuAt] = useState(menu);
  if (menu && menu !== menuAt) setMenuAt(menu);
  const menuPresence = usePresence(menu !== null);

  const [now, setNow] = useState(() => Date.now());
  const limitsOn = show('limits');
  useEffect(() => {
    if (!limitsOn) return;
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [limitsOn]);
  const closeMenu = useCallback(() => setMenu(null), []);

  const limits = useMemo(() => barLimits(dash.data?.limits, now), [dash.data?.limits, now]);
  const summary = agentsSummary(dash.data);
  const conn = connectionState(wsStatus, online);

  const [said, setSaid] = useState('');
  const watched = useRef<Watched>({ connection: null, limits: {}, battery: null });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs after every render on purpose: it diffs against the watched ref and only announces changes
  useEffect(() => {
    const next: Watched = {
      connection: show('connection') && wsStatus !== 'idle' ? conn : null,
      limits: show('limits') ? Object.fromEntries(limits.map((l) => [l.id, l.level])) : {},
      battery: show('host') && host.data?.battery ? batteryTone(host.data.battery) : null,
    };
    const msgs = announcements(watched.current, next, Object.fromEntries(limits.map((l) => [l.id, l.label])));
    watched.current = next;
    if (msgs.length) setSaid(msgs.join('. '));
  });

  if (!visible || !availableItems(platform.hostMetricsAvailable).some((i) => items[i.id])) return null;

  const save = (next: StatusBarSettings) => void updateSettings({ statusBar: next }).catch((err: unknown) => toast.error(statusBarMessages.t('card.saveFailed'), { description: errorMessage(err) }));

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    const r = (e.target as HTMLElement).getBoundingClientRect();
    setMenu(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.top });
  };

  const left = [
    show('limits') && <LimitsItem key="limits" limits={limits} loading={dash.isPending} />,
    (show('host') || show('machines')) && (
      <LoadItem key="load" showHost={show('host')} host={host.data} hostFailed={host.isError} machines={machines.data} machinesFailed={machines.isError} localDeviceId={localDevice.data ?? null} />
    ),
    !inMenu && show('agents') && summary && <AgentsItem key="agents" summary={summary} projectName={project?.name ?? null} />,
  ].filter(Boolean);
  const connectionProblem = conn === 'offline' || (contract !== null && contractSummary(contract).short !== null);
  const right = [
    show('connection') && (!inMenu || connectionProblem) && (
      <ConnectionItem
        key="connection"
        state={conn}
        latencyMs={health.data?.latencyMs ?? null}
        serverVersion={health.data?.version ?? null}
        appVersion={appVersion.data ?? null}
        devices={dash.data?.counters.devices ?? null}
        syncing={syncing}
        contract={contract}
      />
    ),
  ].filter(Boolean);

  const extras = (
    <>
      <div role="status" aria-live="polite" className="sr-only">
        {said}
      </div>
      {menuPresence.mounted && menuAt && <BarMenu at={menuAt} prefs={prefs} onChange={save} onClose={closeMenu} presence={menuPresence} />}
    </>
  );
  if (inMenu)
    return (
      <BarLayout value="menu">
        <div role="group" aria-label={statusBarMessages.t('menu.label')} data-status-bar="menu" onContextMenu={onContextMenu} className="flex flex-col text-small text-muted select-none">
          {left}
          {right}
          {extras}
        </div>
      </BarLayout>
    );
  return (
    <footer
      aria-label={statusBarMessages.t('menu.label')}
      data-status-bar
      onContextMenu={onContextMenu}
      className="@container hidden h-statusbar shrink-0 items-stretch border-t border-line bg-panel px-1.5 text-small text-muted select-none md:flex"
    >
      <div className="flex min-w-0 items-center h-full">{left}</div>
      <div className="ml-auto flex shrink-0 items-center gap-2">{right}</div>
      {extras}
    </footer>
  );
}
