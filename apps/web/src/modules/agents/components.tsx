import type { AgentStatus, Id, ProviderLimitWindow, RunStatus } from '@hive/contracts';
import { useAgentMood } from '@/shell';
import { Avatar, Badge, cn, STATUS_LABEL, StatusDot } from '@/ui';
import { formatResetAt, formatResetIn, limitTone, RUN_STATUS } from './format';
import type { AgentDetails } from './types';

type AvatarAgent = Pick<AgentDetails, 'name' | 'avatar' | 'status'> & { slug?: string; id?: Id };
type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

/** In lists: a still bee (+ status dot). `live` (the one avatar in focus) makes the plush bee follow its state (W2). */
export function AgentAvatar({ agent, size = 'md', withStatus = false, live = false, runId }: { agent: AvatarAgent; size?: AvatarSize; withStatus?: boolean; live?: boolean; runId?: Id | null }) {
  if (live && agent.id) return <LiveAgentAvatar agent={agent} agentId={agent.id} size={size} withStatus={withStatus} runId={runId ?? null} />;
  return <Avatar name={agent.name} src={agent.avatar} slug={agent.slug ?? null} kind="agent" size={size} {...(withStatus ? { status: agent.status } : {})} />;
}

function LiveAgentAvatar({ agent, agentId, size, withStatus, runId }: { agent: AvatarAgent; agentId: Id; size: AvatarSize; withStatus: boolean; runId: Id | null }) {
  const mood = useAgentMood(agentId, agent.status, runId);
  return <Avatar name={agent.name} src={agent.avatar} slug={agent.slug ?? null} kind="agent" size={size} mood={mood} {...(withStatus ? { status: agent.status } : {})} />;
}

export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  const tone = status === 'working' ? 'info' : status === 'blocked' ? 'waiting' : status === 'done' ? 'success' : 'neutral';
  return (
    <Badge tone={tone} dot={false}>
      <StatusDot status={status} className="size-1.5" pulse={false} />
      {STATUS_LABEL[status]}
    </Badge>
  );
}

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const s = RUN_STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

const BAR: Record<ReturnType<typeof limitTone>, string> = {
  ok: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  unknown: 'bg-surface-3',
};

/** Usage bar of one limit window with reset time. */
export function LimitBar({ window: w, now }: { window: ProviderLimitWindow; now?: number }) {
  const tone = limitTone(w.usedPercent);
  const pct = w.usedPercent ?? 0;
  const resetIn = formatResetIn(w.resetsAt, now);
  const resetAt = formatResetAt(w.resetsAt, now);
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{w.label}</span>
        <span className={cn('tabular-nums', tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : 'text-muted')}>
          {w.usedPercent === null ? 'nieznane' : `${Math.round(pct)}%`}
        </span>
      </div>
      <div
        className="h-2 overflow-hidden rounded-full bg-surface-2"
        role="progressbar"
        aria-label={w.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={w.usedPercent === null ? undefined : Math.round(pct)}
        aria-valuetext={w.usedPercent === null ? 'Limit nieznany' : `${Math.round(pct)}% użyte`}
      >
        <div className={cn('h-full rounded-full transition-[width] duration-500', BAR[tone])} style={{ width: `${Math.min(100, Math.max(pct, w.usedPercent ? 2 : 0))}%` }} />
      </div>
      {w.resetsAt && (
        <p className="text-xs text-muted">
          Reset {resetIn}
          {resetAt && <span className="text-subtle"> · {resetAt}</span>}
        </p>
      )}
    </div>
  );
}

/** Chip list editor (traits). Enter or comma adds, Backspace removes the last one. */
export function ChipsInput({ value, onChange, placeholder, max = 20, id }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; max?: number; id?: string }) {
  const add = (raw: string) => {
    const items = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const next = [...value];
    for (const it of items) if (!next.some((x) => x.toLowerCase() === it.toLowerCase()) && next.length < max) next.push(it.slice(0, 40));
    onChange(next);
  };
  return (
    <div className="flex min-h-control-md flex-wrap items-center gap-1.5 rounded-lg border border-border bg-surface px-2 py-1.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
      {value.map((chip) => (
        <span key={chip} className="inline-flex items-center gap-1 rounded-md bg-surface-2 py-0.5 pr-1 pl-2 text-sm">
          {chip}
          <button
            type="button"
            aria-label={`Usuń ${chip}`}
            className="grid size-5 place-items-center rounded text-muted hover:bg-surface-3 hover:text-fg"
            onClick={() => onChange(value.filter((c) => c !== chip))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        id={id}
        className="min-w-24 flex-1 bg-transparent py-0.5 text-sm outline-none placeholder:text-subtle"
        placeholder={value.length ? '' : placeholder}
        onKeyDown={(e) => {
          const target = e.currentTarget;
          if ((e.key === 'Enter' || e.key === ',') && target.value.trim()) {
            e.preventDefault();
            add(target.value);
            target.value = '';
          } else if (e.key === 'Backspace' && !target.value && value.length) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={(e) => {
          if (e.currentTarget.value.trim()) {
            add(e.currentTarget.value);
            e.currentTarget.value = '';
          }
        }}
      />
    </div>
  );
}
