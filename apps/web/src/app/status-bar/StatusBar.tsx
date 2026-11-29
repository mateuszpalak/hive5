import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from '@tanstack/react-router';
import {
  AlertTriangle,
  Battery,
  BatteryCharging,
  BatteryLow,
  BatteryWarning,
  Bot,
  Check,
  CircleCheck,
  CircleHelp,
  Cpu,
  Inbox,
  Laptop,
  MemoryStick,
  OctagonAlert,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { PREVIEW_FEATURE_IDS } from '@hive/contracts';
import { useFeature } from '@/lib/features';
import { useWsStatus } from '@/lib/hooks';
import { useContractState, type ContractState } from '@/lib/server-contract';
import { platform, type HostMetrics } from '@/platform';
import { cn, toast, type LimitLevel } from '@/ui';
import { useSession } from '../session';
import { useAppVersion, useBrowserOnline, useCodeSync, useHostMetrics, useServerHealth, useStatusDashboard } from './data';
import {
  agentsSummary,
  announcements,
  barLimits,
  batteryText,
  batteryTone,
  CONNECTION_LABEL,
  connectionState,
  contractSummary,
  formatGb,
  loadTone,
  memoryPercent,
  plural,
  worstLevel,
  type ConnectionState,
  type LoadTone,
  type Watched,
} from './format';
import { availableItems, readStatusBar, resolveStatusBar, withItem, withVisible, type StatusBarItemId, type StatusBarSettings } from './settings';

/** readable amber ink (≥ 4.5:1 in both themes) — same mix as the dashboard's limit meters */
const WARN_INK = 'text-[color-mix(in_oklab,var(--color-warning)_80%,var(--color-fg))]';

const LIMIT_INK: Record<LimitLevel, string> = { plenty: 'text-success', low: WARN_INK, critical: 'text-danger', unknown: 'text-subtle' };
const LIMIT_ICON: Record<LimitLevel, ReactNode> = {
  plenty: <CircleCheck aria-hidden />,
  low: <AlertTriangle aria-hidden />,
  critical: <OctagonAlert aria-hidden />,
  unknown: <CircleHelp aria-hidden />,
};
const LOAD_INK: Record<LoadTone, string> = { ok: '', high: WARN_INK, critical: 'text-danger' };
const DOT: Record<ConnectionState, string> = { online: 'bg-success', connecting: 'bg-status-blocked', offline: 'bg-danger' };

export const SETTINGS_LINK = '/settings?tab=app';

// ---- building blocks -------------------------------------------------------------------------------

/** One item: a link (or button) the height of the bar, with a tooltip above it on hover/focus. */
function BarItem({
  label,
  tip,
  to,
  onClick,
  align = 'start',
  className,
  children,
  item,
}: {
  label: string;
  tip: ReactNode;
  to?: string;
  onClick?: () => void;
  align?: 'start' | 'end';
  className?: string;
  children: ReactNode;
  item: StatusBarItemId | 'decisions' | 'auto-decided';
}) {
  const router = useRouter();
  const tipId = useId();
  const cls = cn(
    'group/item relative inline-flex h-full shrink-0 items-center gap-1.5 px-2 whitespace-nowrap transition-colors duration-150 hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&_svg]:size-3.5 [&_svg]:shrink-0',
    className,
  );
  const tipEl = (
    <span
      role="tooltip"
      id={tipId}
      className={cn(
        'pointer-events-none absolute bottom-full z-50 mb-1.5 w-max max-w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface px-2.5 py-1.5 text-left text-xs leading-relaxed whitespace-pre-line text-fg opacity-0 shadow-pop transition-opacity duration-150 group-hover/item:opacity-100 group-hover/item:delay-300 group-focus-visible/item:opacity-100',
        align === 'end' ? 'right-0' : 'left-0',
      )}
    >
      {tip}
    </span>
  );
  if (to)
    return (
      <a
        href={to}
        aria-label={label}
        aria-describedby={tipId}
        data-status-item={item}
        className={cls}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          router.history.push(to);
        }}
      >
        {children}
        {tipEl}
      </a>
    );
  return (
    <button type="button" aria-label={label} aria-describedby={tipId} data-status-item={item} className={cls} onClick={onClick}>
      {children}
      {tipEl}
    </button>
  );
}

const Divider = () => <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />;

// ---- items -----------------------------------------------------------------------------------------

function LimitsItem({ limits, loading }: { limits: ReturnType<typeof barLimits>; loading: boolean }) {
  const level = worstLevel(limits.map((l) => l.level));
  const tip = limits.length ? `${limits.map((l) => l.description).join('\n')}\nKliknij, aby otworzyć Konta AI.` : 'Brak danych o limitach — połącz konto Claude w Ustawienia → Konta AI.';
  const label = limits.length ? `Limity Claude. ${limits.map((l) => l.description).join('. ')}` : 'Limity Claude: brak danych';
  return (
    <BarItem item="limits" label={label} tip={tip} to="/settings?tab=ai-accounts" className={cn(level === 'critical' && 'bg-danger-soft/60')}>
      {limits.length === 0 ? (
        <>
          <CircleHelp aria-hidden className="text-subtle" />
          <span>{loading ? 'Limity…' : 'Limity: brak danych'}</span>
        </>
      ) : (
        limits.map((l) => (
          <span key={l.id} data-limit-level={l.level} className="inline-flex items-center gap-1">
            <span className={cn('inline-flex', LIMIT_INK[l.level])}>{LIMIT_ICON[l.level]}</span>
            <span>{l.short}</span>
            <span className={cn('font-medium tabular-nums', LIMIT_INK[l.level])}>{l.left === null ? '—' : `${l.left}%`}</span>
          </span>
        ))
      )}
    </BarItem>
  );
}

function AgentsItems({ summary, inbox }: { summary: ReturnType<typeof agentsSummary>; inbox: boolean }) {
  if (!summary) return null;
  const { working, blocked, decisions, autoDecided } = summary;
  const workingText = working ? `${working} ${plural(working, 'pracuje', 'pracują', 'pracuje')}` : 'Nikt nie pracuje';
  const agentsLabel = [
    working ? `${working} ${plural(working, 'agent pracuje', 'agenci pracują', 'agentów pracuje')}` : 'Żaden agent nie pracuje',
    blocked ? `${blocked} ${plural(blocked, 'czeka', 'czekają', 'czeka')} na Ciebie` : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <>
      <BarItem item="agents" label={`Agenci: ${agentsLabel}`} tip={`${agentsLabel}.\nKliknij, aby otworzyć Pulpit.`} to="/dashboard">
        <Bot aria-hidden className={working ? 'text-status-working' : 'text-subtle'} />
        <span className="tabular-nums">{workingText}</span>
        {blocked > 0 && (
          <span className={cn('tabular-nums', WARN_INK)}>
            · {blocked} {plural(blocked, 'czeka', 'czekają', 'czeka')}
          </span>
        )}
      </BarItem>
      {decisions > 0 && (
        <BarItem
          item="decisions"
          label={`${decisions} ${plural(decisions, 'decyzja czeka', 'decyzje czekają', 'decyzji czeka')} na Ciebie`}
          tip={`Zatwierdzenia, bramki i przekazania, które czekają na Twoją decyzję.\nKliknij, aby otworzyć ${inbox ? 'Skrzynkę' : 'Pulpit'}.`}
          to={inbox ? '/dashboard?tab=inbox' : '/dashboard'}
          className={WARN_INK}
        >
          <Inbox aria-hidden />
          <span className="font-medium tabular-nums">{decisions}</span>
          <span className="@max-3xl:hidden">{plural(decisions, 'decyzja', 'decyzje', 'decyzji')}</span>
        </BarItem>
      )}
      {/* PLQ-430: what autonomy levels and rules allowed without asking me today */}
      {autoDecided > 0 && (
        <BarItem
          item="auto-decided"
          label={`Hive5 zdecydował dziś za Ciebie ${autoDecided} ${autoDecided === 1 ? 'raz' : 'razy'}`}
          tip={`Hive5 zdecydował dziś za Ciebie ${autoDecided} ${autoDecided === 1 ? 'raz' : 'razy'} — poziom autonomii albo reguła „Zawsze pozwalaj”.\nKliknij, aby zobaczyć, co i dlaczego.`}
          to="/agents/decided"
        >
          <Sparkles aria-hidden />
          <span className="font-medium tabular-nums">{autoDecided}</span>
          <span className="@max-3xl:hidden">{autoDecided === 1 ? 'raz' : 'razy'} za Ciebie</span>
        </BarItem>
      )}
    </>
  );
}

function BatteryIcon({ b }: { b: NonNullable<HostMetrics['battery']> }) {
  if (b.charging) return <BatteryCharging aria-hidden />;
  const tone = batteryTone(b);
  if (tone === 'critical') return <BatteryWarning aria-hidden />;
  if (tone === 'high') return <BatteryLow aria-hidden />;
  return <Battery aria-hidden />;
}

function HostItem({ metrics, failed }: { metrics: HostMetrics | undefined; failed: boolean }) {
  if (!metrics) {
    return (
      <BarItem
        item="host"
        label="Obciążenie komputera: brak odczytu"
        tip={failed ? 'Nie udało się odczytać obciążenia komputera.' : 'Odczytuję obciążenie komputera…'}
        to="/settings?tab=devices"
        align="end"
      >
        <Cpu aria-hidden className="text-subtle" />
        <span>{failed ? 'Brak odczytu' : 'CPU…'}</span>
      </BarItem>
    );
  }
  const cpu = Math.round(metrics.cpuPercent);
  const ram = memoryPercent(metrics);
  const b = metrics.battery;
  const lines = [
    `Procesor: ${cpu}% (${metrics.cpuCount} ${plural(metrics.cpuCount, 'rdzeń', 'rdzenie', 'rdzeni')})`,
    `Pamięć: ${formatGb(metrics.memoryUsed)} z ${formatGb(metrics.memoryTotal)} (${ram}%)`,
    b ? batteryText(b) : null,
  ].filter(Boolean) as string[];
  return (
    <BarItem item="host" label={`Obciążenie komputera. ${lines.join('. ')}`} tip={`${lines.join('\n')}\nOdświeżane co 5 s.`} to="/settings?tab=devices" align="end">
      <span className={cn('inline-flex items-center gap-1', LOAD_INK[loadTone(cpu)])}>
        <Cpu aria-hidden />
        <span className="@max-2xl:hidden">CPU</span>
        <span className="min-w-[3.5ch] text-right tabular-nums">{cpu}%</span>
      </span>
      <span className={cn('inline-flex items-center gap-1', LOAD_INK[loadTone(ram)])}>
        <MemoryStick aria-hidden />
        <span className="@max-2xl:hidden">RAM</span>
        <span className="min-w-[3.5ch] text-right tabular-nums">{ram}%</span>
      </span>
      {b && (
        <span className={cn('inline-flex items-center gap-1', LOAD_INK[batteryTone(b)])}>
          <BatteryIcon b={b} />
          <span className="tabular-nums">{b.percent}%</span>
        </span>
      )}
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
  const lines = [
    `Serwer: ${CONNECTION_LABEL[state].toLowerCase()}${state === 'online' && latencyMs !== null ? `, odpowiedź w ${latencyMs} ms` : ''}`,
    devices && devices.total > 0 ? `Urządzenia: ${devices.online} z ${devices.total} online` : null,
    syncing.length ? `Indeksowanie kodu: ${syncing.join(', ')}` : null,
    serverVersion ? `Wersja serwera: ${serverVersion}` : null,
    appVersion ? `Wersja aplikacji: ${appVersion}` : null,
    ...summary.lines,
  ].filter(Boolean) as string[];
  return (
    <BarItem
      item="connection"
      label={`Połączenie. ${lines.join('. ')}`}
      tip={`${lines.join('\n')}\nKliknij, aby otworzyć ustawienia aplikacji.`}
      to={SETTINGS_LINK}
      align="end"
      className={cn(state === 'offline' && 'text-danger')}
    >
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT[state])} />
      <span>{CONNECTION_LABEL[state]}</span>
      {state === 'online' && latencyMs !== null && <span className="text-subtle tabular-nums @max-3xl:hidden">{latencyMs} ms</span>}
      {syncing.length > 0 && (
        <span className="inline-flex items-center gap-1 text-status-working">
          <RefreshCw aria-hidden className="motion-safe:animate-spin [animation-duration:2.4s]" />
          <span className="@max-3xl:hidden">Indeksuję kod</span>
        </span>
      )}
      {devices && devices.total > 0 && (
        <span className="inline-flex items-center gap-1 @max-2xl:hidden">
          <Laptop aria-hidden />
          <span className="tabular-nums">
            {devices.online}/{devices.total}
          </span>
        </span>
      )}
      {serverVersion && <span className="text-subtle tabular-nums @max-4xl:hidden">v{serverVersion}</span>}
      {summary.short && (
        <span data-testid="contract-mismatch" className={cn('inline-flex items-center gap-1', WARN_INK)}>
          <AlertTriangle aria-hidden />
          <span className="@max-3xl:hidden">{summary.short}</span>
        </span>
      )}
    </BarItem>
  );
}

// ---- context menu ----------------------------------------------------------------------------------

function BarMenu({ at, prefs, onChange, onClose }: { at: { x: number; y: number }; prefs: StatusBarSettings; onChange: (next: StatusBarSettings) => void; onClose: () => void }) {
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  const resolved = resolveStatusBar(prefs);
  const items = availableItems(platform.hostMetricsAvailable);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { offsetWidth: w, offsetHeight: h } = el;
    setPos({ left: Math.max(8, Math.min(at.x, window.innerWidth - w - 8)), top: Math.max(8, at.y - h - 4) });
    el.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
  }, [at]);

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
  }, [onClose]);

  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
  };
  const row = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-fg outline-none hover:bg-surface-2 focus-visible:bg-surface-2';

  return createPortal(
    <div ref={ref} role="menu" aria-label="Pasek stanu" onKeyDown={move} style={pos} className="fixed z-50 min-w-60 animate-pop-in rounded-xl border border-border bg-surface p-1 shadow-pop">
      <div className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-subtle">Pokazuj na pasku stanu</div>
      {items.map((it) => (
        <button key={it.id} type="button" role="menuitemcheckbox" aria-checked={resolved.items[it.id]} className={row} onClick={() => onChange(withItem(prefs, it.id, !resolved.items[it.id]))}>
          <span className="grid size-4 place-items-center [&>svg]:size-4">{resolved.items[it.id] && <Check aria-hidden />}</span>
          {it.label}
        </button>
      ))}
      <div className="my-1 h-px bg-border" />
      <button
        type="button"
        role="menuitem"
        className={row}
        onClick={() => {
          onClose();
          onChange(withVisible(prefs, false));
          toast.info('Pasek stanu ukryty', { description: 'Włączysz go w Ustawienia → Aplikacja.' });
        }}
      >
        <span className="size-4" />
        Ukryj pasek stanu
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
        Ustawienia paska stanu…
      </button>
    </div>,
    document.body,
  );
}

// ---- the bar ---------------------------------------------------------------------------------------

/**
 * Status bar on the bottom edge of the content column (desktop and browser, md+; phones keep their
 * bottom navigation instead). Every item can be switched off in Ustawienia → Aplikacja or with a
 * right click on the bar.
 */
export function StatusBar() {
  const { settings, updateSettings } = useSession();
  const prefs = readStatusBar(settings);
  const { visible, items } = resolveStatusBar(prefs);
  const show = (id: StatusBarItemId) => visible && items[id] && (id !== 'host' || platform.hostMetricsAvailable);

  const needsDashboard = show('limits') || show('agents') || show('connection');
  const dash = useStatusDashboard(needsDashboard);
  const host = useHostMetrics(show('host'));
  const health = useServerHealth(show('connection'));
  const appVersion = useAppVersion(show('connection'));
  const syncing = useCodeSync(show('connection'));
  const contract = useContractState();
  const wsStatus = useWsStatus();
  const online = useBrowserOnline();
  const inbox = useFeature(PREVIEW_FEATURE_IDS.inbox);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  // limits re-render once a minute so „odnowi się za …” stays right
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

  // live region: only changes that matter (connection lost/back, a limit under 20 %, low battery)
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

  const save = (next: StatusBarSettings) =>
    void updateSettings({ statusBar: next }).catch((err: unknown) => toast.error('Nie udało się zapisać ustawień paska stanu', { description: (err as Error).message }));

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    // keyboard (context-menu key / Shift+F10) has no pointer position — open above the focused item
    const r = (e.target as HTMLElement).getBoundingClientRect();
    setMenu(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.top });
  };

  const left = [
    show('limits') && <LimitsItem key="limits" limits={limits} loading={dash.isPending} />,
    show('agents') && summary && <AgentsItems key="agents" summary={summary} inbox={inbox} />,
  ].filter(Boolean);
  const right = [
    show('host') && <HostItem key="host" metrics={host.data} failed={host.isError} />,
    show('connection') && (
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
  const withDividers = (nodes: ReactNode[]) => nodes.flatMap((n, i) => (i ? [<Divider key={`d${i}`} />, n] : [n]));

  return (
    <footer
      aria-label="Pasek stanu"
      data-status-bar
      onContextMenu={onContextMenu}
      className="@container hidden h-6.5 shrink-0 items-stretch border-t border-border bg-surface px-1 text-xs text-muted select-none md:flex"
    >
      <div className="flex min-w-0 items-center">{withDividers(left)}</div>
      <div className="ml-auto flex min-w-0 items-center">{withDividers(right)}</div>
      <div role="status" aria-live="polite" className="sr-only">
        {said}
      </div>
      {menu && <BarMenu at={menu} prefs={prefs} onChange={save} onClose={closeMenu} />}
    </footer>
  );
}
