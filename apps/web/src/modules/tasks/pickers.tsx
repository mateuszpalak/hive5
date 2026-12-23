import { useId, useState, type KeyboardEvent } from 'react';
import type { Actor, TaskAssignee, TaskPriority } from '@hive/contracts';
import { cn, Input, Select } from '@/ui';
import { useAssignees } from './api';
import { PRIORITIES, PRIORITY_LABEL } from './format';
import { actorKey } from './logic';
import { LabelChip } from './parts';
import type { TaskColumn } from './types';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

export function parseActorKey(key: string): TaskAssignee | null {
  const [kind, id] = key.split(':');
  if ((kind === 'user' || kind === 'agent') && id) return { kind, id };
  return null;
}

export function AssigneeSelect({
  value,
  onChange,
  id,
  className,
  disabled,
  agentsOnly,
}: {
  value: Actor | null;
  onChange: (actor: TaskAssignee | null) => void;
  id?: string;
  className?: string;
  disabled?: boolean;
  agentsOnly?: boolean;
}) {
  const { data } = useAssignees();
  return (
    <Select id={id} className={className} disabled={disabled} value={actorKey(value)} onChange={(e) => onChange(parseActorKey(e.target.value))} aria-label={t('assignee')}>
      <option value="none">{agentsOnly ? t('pickAnAgent') : t('unassigned')}</option>
      {!agentsOnly && (data?.users.length ?? 0) > 0 && (
        <optgroup label={t('people')}>
          {data!.users.map((u) => (
            <option key={u.id} value={`user:${u.id}`}>
              {u.name}
            </option>
          ))}
        </optgroup>
      )}
      {(data?.agents.length ?? 0) > 0 && (
        <optgroup label={t('agents')}>
          {data!.agents.map((a) => (
            <option key={a.id} value={`agent:${a.id}`}>
              {a.avatar && !/^(https?:|data:|\/)/.test(a.avatar) ? `${a.avatar} ` : ''}
              {a.name}
            </option>
          ))}
        </optgroup>
      )}
    </Select>
  );
}

export function PrioritySelect({ value, onChange, id, className }: { value: TaskPriority; onChange: (p: TaskPriority) => void; id?: string; className?: string }) {
  return (
    <Select id={id} className={className} value={value} onChange={(e) => onChange(e.target.value as TaskPriority)} aria-label={t('priority')}>
      {PRIORITIES.map((p) => (
        <option key={p} value={p}>
          {PRIORITY_LABEL[p]}
        </option>
      ))}
    </Select>
  );
}

export function StatusSelect({ value, onChange, columns, id, className }: { value: string; onChange: (s: string) => void; columns: TaskColumn[]; id?: string; className?: string }) {
  return (
    <Select id={id} className={className} value={value} onChange={(e) => onChange(e.target.value)} aria-label={t('status')}>
      {columns.map((c) => (
        <option key={c.key} value={c.key}>
          {c.name}
        </option>
      ))}
      {!columns.some((c) => c.key === value) && <option value={value}>{value}</option>}
    </Select>
  );
}

export function LabelsInput({
  value,
  onChange,
  suggestions = [],
  id,
  quiet = false,
  autoFocus = false,
}: {
  value: string[];
  onChange: (labels: string[]) => void;
  suggestions?: string[];
  id?: string;
  quiet?: boolean;
  autoFocus?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const listId = useId();
  const add = (raw: string) => {
    const l = raw.trim().replace(/,$/, '').slice(0, 40);
    if (!l || value.some((v) => v.toLowerCase() === l.toLowerCase())) return setDraft('');
    onChange([...value, l].slice(0, 20));
    setDraft('');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add(draft);
    } else if (e.key === 'Backspace' && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  };
  const available = suggestions.filter((s) => !value.some((v) => v.toLowerCase() === s.toLowerCase()));
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-1 rounded-lg border px-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25',
        quiet ? '-ml-2 min-h-control-sm w-[calc(100%+0.5rem)] border-transparent bg-transparent hover:border-line-strong' : 'min-h-control-md border-border-strong bg-surface py-0.5',
      )}
    >
      {value.map((l) => (
        <LabelChip key={l} label={l} onRemove={() => onChange(value.filter((x) => x !== l))} />
      ))}
      <Input
        id={id}
        autoFocus={autoFocus}
        list={listId}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => draft.trim() && add(draft)}
        placeholder={value.length ? '' : t('addALabel')}
        controlSize="sm"
        className="min-w-16 flex-1 border-0 bg-transparent px-1 shadow-none focus:ring-0"
        aria-label={t('newLabel')}
      />
      <datalist id={listId}>
        {available.slice(0, 30).map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  );
}
