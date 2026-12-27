import type { DeviceLoad } from '@hive/contracts';
import type { HostMetrics } from '@/platform';
import { cn } from '@/ui';
import { BarItem, LOAD_INK } from './BarItem';
import { batteryText, batteryTone, formatGb, loadTone, machinesSummary, memoryPercent, type LoadTone, type MachineLine } from './format';
import { statusBarMessages } from './messages';

const DEVICES_LINK = '/settings?tab=devices';
const FILL: Record<LoadTone, string> = { ok: 'bg-muted', high: 'bg-warning', critical: 'bg-danger' };

interface CardRow {
  key: string;
  name: string;
  local?: boolean;
  cpu: number | null;
  ram: number | null;
  battery?: { percent: number; tone: LoadTone };
  note?: string;
}

const peak = (l: MachineLine): number => Math.max(l.cpu ?? 0, l.ram ?? 0);

function Meter({ label, percent, tone }: { label: string; percent: number; tone: LoadTone }) {
  return (
    <>
      <span className="text-muted">{label}</span>
      <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-line">
        <span className={cn('block h-full rounded-full', FILL[tone])} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
      </span>
      <span className={cn('text-right tabular-nums', LOAD_INK[tone])}>{percent}%</span>
    </>
  );
}

function LoadCard({ rows }: { rows: CardRow[] }) {
  const { t } = statusBarMessages;
  return (
    <span data-testid="load-card" className="flex w-64 flex-col gap-3 py-0.5 whitespace-normal">
      {rows.map((r) => (
        <span key={r.key} className="flex flex-col gap-1.5">
          <span className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate font-medium">{r.name}</span>
            {r.local && <span className="shrink-0 text-subtle">{t('load.thisComputer')}</span>}
          </span>
          {r.cpu === null || r.ram === null ? (
            <span className="text-muted">{r.note}</span>
          ) : (
            <span className="grid grid-cols-[3.5rem_1fr_2.5rem] items-center gap-x-2 gap-y-1 font-mono text-[11px]">
              <Meter label="cpu" percent={r.cpu} tone={loadTone(r.cpu)} />
              <Meter label="ram" percent={r.ram} tone={loadTone(r.ram)} />
              {r.battery && <Meter label={t('host.batteryShort')} percent={r.battery.percent} tone={r.battery.tone} />}
            </span>
          )}
        </span>
      ))}
      <span className="text-subtle">{t('load.open')}</span>
    </span>
  );
}

const machineRow = (l: MachineLine): CardRow => ({ key: l.deviceId, name: l.name, cpu: l.cpu, ram: l.ram, note: l.text });

function HostLoad({ metrics, others, localName }: { metrics: HostMetrics; others: DeviceLoad[]; localName: string | null }) {
  const { t } = statusBarMessages;
  const cpu = Math.round(metrics.cpuPercent);
  const ram = memoryPercent(metrics);
  const b = metrics.battery;
  const summary = machinesSummary(others);
  const lines = [
    t('host.cpu', { percent: cpu, count: metrics.cpuCount }),
    t('host.memory', { used: formatGb(metrics.memoryUsed), total: formatGb(metrics.memoryTotal), percent: ram }),
    b ? batteryText(b) : null,
    ...summary.lines.map((l) => l.text),
  ].filter(Boolean) as string[];
  const rows: CardRow[] = [
    { key: 'local', name: localName ?? t('load.thisComputer'), local: localName !== null, cpu, ram, ...(b ? { battery: { percent: b.percent, tone: batteryTone(b) } } : {}) },
    ...summary.lines.map(machineRow),
  ];
  const moreTone = summary.busiest ? loadTone(peak(summary.busiest)) : 'ok';
  return (
    <BarItem item="host" label={t('host.label', { lines: lines.join('. ') })} tip={<LoadCard rows={rows} />} to={DEVICES_LINK} align="end">
      <span className={cn('inline-flex items-center gap-1', LOAD_INK[loadTone(cpu)])}>
        <span>cpu</span>
        <span className="tabular-nums">{cpu}%</span>
      </span>
      <span className={cn('inline-flex items-center gap-1', LOAD_INK[loadTone(ram)])}>
        <span>ram</span>
        <span className="tabular-nums">{ram}%</span>
      </span>
      {b && (
        <span className={cn('inline-flex items-center gap-1', LOAD_INK[batteryTone(b)])}>
          <span>{t('host.batteryShort')}</span>
          <span className="tabular-nums">{b.percent}%</span>
        </span>
      )}
      {summary.online > 0 && <span className={cn('tabular-nums @max-3xl:hidden', moreTone === 'ok' ? 'text-muted' : LOAD_INK[moreTone])}>{t('load.more', { count: summary.online })}</span>}
    </BarItem>
  );
}

function MachinesLoad({ machines }: { machines: DeviceLoad[] }) {
  const { t } = statusBarMessages;
  const { online, busiest, lines } = machinesSummary(machines);
  const summary = [t('machines.summary', { count: online }), ...lines.map((l) => l.text)];
  const first = lines[0];
  return (
    <BarItem item="machines" label={t('machines.label', { lines: summary.join('. ') })} tip={<LoadCard rows={lines.map(machineRow)} />} to={DEVICES_LINK} align="end">
      <span className="tabular-nums">{t('machines.short', { count: online })}</span>
      {busiest ? (
        <span className="inline-flex min-w-0 items-center gap-1 @max-3xl:hidden">
          <span className="max-w-32 truncate">{busiest.name}</span>
          <span className={cn('tabular-nums', LOAD_INK[loadTone(busiest.cpu ?? 0)])}>cpu {busiest.cpu}%</span>
          <span className={cn('tabular-nums', LOAD_INK[loadTone(busiest.ram ?? 0)])}>ram {busiest.ram}%</span>
        </span>
      ) : (
        first && <span className="max-w-72 min-w-0 truncate text-muted @max-3xl:hidden">{first.text}</span>
      )}
    </BarItem>
  );
}

export function LoadItem({
  showHost,
  host,
  hostFailed,
  machines,
  machinesFailed,
  localDeviceId,
}: {
  showHost: boolean;
  host: HostMetrics | undefined;
  hostFailed: boolean;
  machines: DeviceLoad[] | undefined;
  machinesFailed: boolean;
  localDeviceId: string | null;
}) {
  const { t } = statusBarMessages;
  if (showHost) {
    if (!host)
      return (
        <BarItem item="host" label={t('host.noReading')} tip={hostFailed ? t('host.failed') : t('host.reading')} to={DEVICES_LINK} align="end">
          <span>{hostFailed ? t('host.noReadingShort') : 'cpu…'}</span>
        </BarItem>
      );
    const all = machines ?? [];
    const local = localDeviceId ? all.find((m) => m.deviceId === localDeviceId) : undefined;
    return <HostLoad metrics={host} others={all.filter((m) => m !== local)} localName={local?.name ?? null} />;
  }
  if (!machines) {
    if (!machinesFailed) return null;
    return (
      <BarItem item="machines" label={t('machines.unavailable')} tip={t('machines.unavailable')} to={DEVICES_LINK} align="end">
        <span className="text-muted">{t('machines.unavailableShort')}</span>
      </BarItem>
    );
  }
  if (machines.length === 0) return null;
  return <MachinesLoad machines={machines} />;
}
