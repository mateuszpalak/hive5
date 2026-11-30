import { useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import type { Mention } from '@hive/contracts';
import { usePresence } from '@/shell';
import { Avatar, cn, Input, StatusMark } from '@/ui';
import { filterCandidates, type MentionCandidate } from '../mentions';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

/** channel members are people and Hive5 agents (remote A2A agents are only mentioned) */
type MemberCandidate = MentionCandidate & { kind: 'user' | 'agent' };

function Row({ c, selected, onToggle, disabled }: { c: MemberCandidate; selected: boolean; onToggle: () => void; disabled?: boolean }) {
  const presence = usePresence(c.kind === 'user' ? c.id : null);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      disabled={disabled}
      onClick={onToggle}
      className={cn('flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-surface-2 disabled:opacity-50', selected && 'bg-accent-soft/60 dark:bg-accent/10')}
    >
      <Avatar name={c.name} src={c.avatar} slug={c.kind === 'agent' ? c.hint : null} size="sm" kind={c.kind} {...(c.kind === 'user' ? { status: presence } : {})} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <span className="min-w-0 truncate">{c.name}</span>
          <StatusMark status={c.status} />
        </span>
        <span className="block truncate text-xs text-subtle">{c.kind === 'agent' ? `Agent · @${c.hint}` : c.hint}</span>
      </span>
      <span className={cn('grid size-5 place-items-center rounded-md border', selected ? 'border-accent bg-accent text-accent-fg' : 'border-border')}>
        {selected && <Check className="size-3.5" />}
      </span>
    </button>
  );
}

/** Searchable multi-select of people and agents. */
export function MemberPicker({
  candidates,
  value,
  onChange,
  exclude = [],
  max,
  autoFocus,
}: {
  candidates: MentionCandidate[];
  value: Mention[];
  onChange: (v: Mention[]) => void;
  exclude?: Mention[];
  max?: number;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const excluded = useMemo(() => new Set(exclude.map((m) => `${m.kind}:${m.id}`)), [exclude]);
  const list = useMemo(
    () =>
      filterCandidates(
        candidates.filter((c): c is MemberCandidate => c.kind !== 'remote' && !excluded.has(`${c.kind}:${c.id}`)),
        q,
        200,
      ) as MemberCandidate[],
    [candidates, excluded, q],
  );
  const selected = new Set(value.map((m) => `${m.kind}:${m.id}`));
  const full = max !== undefined && value.length >= max;
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('members.search')} className="pl-9" {...(autoFocus ? { 'data-autofocus': true } : {})} />
      </div>
      <div role="listbox" aria-multiselectable className="max-h-72 space-y-0.5 overflow-y-auto scrollbar-thin">
        {list.length === 0 && <p className="px-2 py-6 text-center text-sm text-muted">{tr('members.none')}</p>}
        {list.map((c) => {
          const key = `${c.kind}:${c.id}`;
          const isSel = selected.has(key);
          return (
            <Row
              key={key}
              c={c}
              selected={isSel}
              disabled={!isSel && full}
              onToggle={() => onChange(isSel ? value.filter((m) => `${m.kind}:${m.id}` !== key) : [...value, { kind: c.kind, id: c.id }])}
            />
          );
        })}
      </div>
    </div>
  );
}
