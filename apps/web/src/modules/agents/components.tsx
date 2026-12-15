import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import type { AgentStatus, Id, RunStatus } from '@hive/contracts';
import { useAgentMood } from '@/shell';
import { Avatar, Badge, STATUS_LABEL, StatusDot } from '@/ui';
import { RUN_STATUS } from './format';
import type { AgentDetails } from './types';
import { agentsMessages } from './messages';

type AvatarAgent = Pick<AgentDetails, 'name' | 'avatar' | 'status'> & { slug?: string; id?: Id };
type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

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

export function RunStatusBadge({ status, queued = false }: { status: RunStatus; queued?: boolean }) {
  const s = RUN_STATUS[queued && status === 'waiting_for_runner' ? 'queued' : status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function RemovableChip({ label, onRemove, children }: { label: string; onRemove: () => void; children: ReactNode }) {
  return (
    <span className="inline-flex h-5 max-w-full min-w-0 items-center gap-0.5 rounded-xs border border-line pr-px pl-1.5 text-xs font-medium text-muted pointer-coarse:h-control-sm">
      <span className="min-w-0 truncate">{children}</span>
      <button
        type="button"
        aria-label={label}
        title={label}
        className="grid size-4 shrink-0 place-items-center rounded-[3px] text-subtle hover:bg-selected hover:text-ink pointer-coarse:size-touch"
        onClick={onRemove}
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  );
}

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
        <RemovableChip key={chip} label={agentsMessages.t('removeChip', { chip })} onRemove={() => onChange(value.filter((c) => c !== chip))}>
          {chip}
        </RemovableChip>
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
