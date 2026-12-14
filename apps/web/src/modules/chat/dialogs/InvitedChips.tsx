import { X } from 'lucide-react';
import type { Mention } from '@hive/contracts';
import { Badge } from '@/ui';
import type { MentionCandidate } from '../mentions';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

export function InvitedChips({ candidates, value, onChange }: { candidates: readonly MentionCandidate[]; value: readonly Mention[]; onChange: (v: Mention[]) => void }) {
  if (value.length === 0) return null;
  const names = new Map(candidates.map((c) => [`${c.kind}:${c.id}`, c.name]));
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={tr('members.invited')}>
      {value.map((m) => {
        const key = `${m.kind}:${m.id}`;
        const name = names.get(key) ?? m.id;
        return (
          <li key={key}>
            <Badge tone="tag" className="pr-0.5 text-ink">
              {name}
              <button
                type="button"
                aria-label={tr('members.remove', { name })}
                className="grid size-4 place-items-center rounded-xs text-muted hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => onChange(value.filter((v) => `${v.kind}:${v.id}` !== key))}
              >
                <X className="size-3" aria-hidden />
              </button>
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}
