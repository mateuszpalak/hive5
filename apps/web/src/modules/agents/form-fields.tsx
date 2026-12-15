import { useId, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Plus, Search } from 'lucide-react';
import { AGENT_INVOCATION_MODES, orgMembersResponseSchema, type AgentInvocationMode, type AgentInvocationPolicy } from '@hive/contracts';
import { api, coreKeys, lazyRecord, useSession } from '@/shell';
import { Avatar, Badge, Button, Choice, cn, Input, Spinner, Tabs } from '@/ui';
import { RemovableChip } from './components';
import { INVOCATION_MODE_LABEL, PERMISSIONS } from './format';
import type { AgentFormValues, PickerOption } from './types';
import { formMessages } from './form.messages';

const { t: tr, rich } = formMessages;

const INVOCATION_HELP: Readonly<Record<AgentInvocationMode, string>> = lazyRecord(AGENT_INVOCATION_MODES, (m) => tr(`invocation.${m}`));

function InvocationAllowlist({ value, onChange, ownerId }: { value: AgentInvocationPolicy; onChange: (v: AgentInvocationPolicy) => void; ownerId: string | null }) {
  const { org } = useSession();
  const members = useQuery({
    queryKey: coreKeys.members(org.id),
    staleTime: 60_000,
    queryFn: () => api.get(`/api/orgs/${org.id}/members`, orgMembersResponseSchema),
  });
  const selected = new Set(value.allowlist);
  const toggle = (id: string) => onChange({ ...value, allowlist: selected.has(id) ? value.allowlist.filter((x) => x !== id) : [...value.allowlist, id] });
  return (
    <div className="rounded-lg border border-line p-2">
      {members.isLoading ? (
        <Spinner />
      ) : (
        <ul className="max-h-56 space-y-0.5 overflow-y-auto scrollbar-thin" aria-label={tr('invocation.people')}>
          {(members.data?.members ?? [])
            .filter((m) => m.userId !== ownerId)
            .map((m) => (
              <li key={m.userId}>
                <label className="flex min-h-control-md cursor-pointer items-center gap-2 rounded-sm px-2 text-sm hover:bg-selected">
                  <input type="checkbox" checked={selected.has(m.userId)} onChange={() => toggle(m.userId)} className="accent-[var(--color-accent)]" />
                  <Avatar name={m.user.name || m.user.email} src={m.user.avatarUrl} size="xs" />
                  <span className="min-w-0 flex-1 truncate">{m.user.name || m.user.email}</span>
                </label>
              </li>
            ))}
        </ul>
      )}
      {value.allowlist.length === 0 && !members.isLoading && <p className="px-2 pt-1 text-xs text-muted">{tr('invocation.nobodyPicked')}</p>}
    </div>
  );
}

export function InvocationPolicyField({ value, onChange, ownerId }: { value: AgentInvocationPolicy; onChange: (v: AgentInvocationPolicy) => void; ownerId: string | null }) {
  const legend = useId();
  return (
    <div role="group" aria-labelledby={legend} className="space-y-2">
      <p id={legend} className="text-sm font-medium">
        {tr('invocation.legend')}
      </p>
      <Tabs<AgentInvocationMode>
        variant="segmented"
        className="max-w-full"
        value={value.mode}
        onChange={(mode) => onChange({ ...value, mode })}
        items={AGENT_INVOCATION_MODES.map((mode) => ({ id: mode, label: INVOCATION_MODE_LABEL[mode] }))}
      />
      <p className="text-xs text-muted">{INVOCATION_HELP[value.mode]}</p>
      {value.mode === 'allowlist' && <InvocationAllowlist value={value} onChange={onChange} ownerId={ownerId} />}
      <p className="text-xs text-muted">{rich('invocation.commands', { stop: <code>!stop</code>, reset: <code>!reset</code>, off: <code>!off</code>, on: <code>!on</code> })}</p>
    </div>
  );
}

export function PermissionsField({ value, onChange }: { value: AgentFormValues['permissions']; onChange: (v: AgentFormValues['permissions']) => void }) {
  const legend = useId();
  return (
    <div className="space-y-2">
      <p id={legend} className="text-sm font-medium">
        {tr('permissions.legend')}
      </p>
      <div role="radiogroup" aria-labelledby={legend} className="flex flex-col gap-1.5">
        {(Object.keys(PERMISSIONS) as AgentFormValues['permissions'][]).map((mode) => {
          const on = value === mode;
          return (
            <Choice key={mode} layout="row" checked={on} onChange={() => onChange(mode)} className="h-auto min-h-10 items-start py-2 aria-checked:bg-panel">
              <span aria-hidden className={cn('mt-0.5 grid size-3.5 shrink-0 place-items-center rounded-full border-[1.5px]', on ? 'border-honey' : 'border-line-strong')}>
                {on && <span className="size-1.5 rounded-full bg-honey" />}
              </span>
              <span className="min-w-0 flex-1 leading-snug">
                <span className="block text-sm">{PERMISSIONS[mode].label}</span>
                <span className="block text-xs text-muted">{PERMISSIONS[mode].description}</span>
              </span>
            </Choice>
          );
        })}
      </div>
    </div>
  );
}

function PickerList({ options, selected, onAdd, kindLabel, icon }: { options: PickerOption[]; selected: Set<string>; onAdd: (slug: string) => void; kindLabel: string; icon: ReactNode }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const rest = options.filter((o) => !selected.has(o.slug));
  const list = rest.filter((o) => !q || o.name.toLowerCase().includes(q) || o.slug.includes(q) || o.description.toLowerCase().includes(q));
  return (
    <div className="space-y-2 rounded-lg border border-line p-2">
      {rest.length > 6 && (
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr('picker.search', { kind: kindLabel })}
            className="pl-8"
            aria-label={tr('picker.search', { kind: kindLabel })}
          />
        </div>
      )}
      {rest.length === 0 ? (
        <p className="px-1 text-xs text-muted">{tr('picker.allPicked')}</p>
      ) : (
        <ul className="max-h-72 space-y-0.5 overflow-y-auto scrollbar-thin">
          {list.map((o) => (
            <li key={o.slug}>
              <button
                type="button"
                disabled={!o.installed}
                onClick={() => onAdd(o.slug)}
                className="flex min-h-control-lg w-full items-start gap-2.5 rounded-sm px-2 py-1.5 text-left hover:bg-selected disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
              >
                <span className="mt-0.5 shrink-0 text-muted [&>svg]:size-4">{icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink">{o.name}</span>
                  {o.description && <span className="line-clamp-1 block text-xs text-muted">{o.description}</span>}
                </span>
                {!o.installed && <Badge className="shrink-0">{tr('picker.install')}</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Picker({
  options,
  value,
  onChange,
  icon,
  emptyText,
  kindLabel,
  addLabel,
  defaultOpen = false,
}: {
  options: PickerOption[];
  value: string[];
  onChange: (v: string[]) => void;
  icon: ReactNode;
  emptyText: string;
  kindLabel: string;
  addLabel: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  const selected = new Set(value);
  const nameOf = (slug: string) => options.find((o) => o.slug === slug)?.name;
  if (options.length === 0 && value.length === 0) return <p className="text-sm text-muted">{emptyText}</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {value.length === 0 && <span className="text-sm text-muted">{tr('picker.none')}</span>}
        {value.map((slug) => {
          const name = nameOf(slug);
          return (
            <RemovableChip key={slug} label={tr('picker.remove', { name: name ?? slug })} onRemove={() => onChange(value.filter((s) => s !== slug))}>
              {name ?? (
                <>
                  {slug} <span className="text-danger">{tr('picker.unavailable')}</span>
                </>
              )}
            </RemovableChip>
          );
        })}
        {options.length > 0 && (
          <Button size="sm" variant="ghost" icon={open ? <Check className="size-3.5" /> : <Plus className="size-3.5" />} aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
            {open ? tr('picker.done') : addLabel}
          </Button>
        )}
      </div>
      {open && options.length > 0 && (
        <div id={listId}>
          <PickerList options={options} selected={selected} onAdd={(slug) => onChange([...value, slug])} kindLabel={kindLabel} icon={icon} />
        </div>
      )}
    </div>
  );
}
