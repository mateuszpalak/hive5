import { WORK_STREAM_GROUPS, type WorkStreamCounts } from '@hive/contracts';
import { groupLabel } from './logic';

export function GroupCounts({ counts, mine }: { counts: WorkStreamCounts; mine: boolean }) {
  const shown = WORK_STREAM_GROUPS.filter((g) => counts[g] > 0);
  if (!shown.length) return null;
  return (
    <span className="flex flex-wrap gap-x-4 gap-y-0.5 text-small text-muted">
      {shown.map((g) => (
        <span key={g}>
          {groupLabel(g, mine)} <span className="font-mono text-ink tabular-nums">{counts[g]}</span>
        </span>
      ))}
    </span>
  );
}
