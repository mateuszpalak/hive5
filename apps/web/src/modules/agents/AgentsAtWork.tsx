import { useEffect, useState } from 'react';
import type { AgentWorkItem } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, formatRenewsAt, ListGroup, ListRow } from '@/ui';
import { ApprovalCard } from './ApprovalCard';
import { payerLabel, taskLabel, workChip, type AtWorkGroup, type AtWorkRow } from './at-work';
import { AgentAvatar } from './components';
import { runLength } from './format';
import type { AgentApproval } from './types';
import { workMessages } from './work.messages';

const { t } = workMessages;

const SHOWN_FIRST = 6;
const CLOCK_STEP_MS = 30_000;

function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_STEP_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function timeText(item: AgentWorkItem, now: number): string {
  const time = runLength(item.startedAt, item.finishedAt, now);
  if (item.finishedAt) return time ? t('time.failed', { time }) : t('time.failedAtOnce');
  return time ? t('time.running', { time }) : t('time.justStarted');
}

function WorkRow({ row: { item, agent }, approvals, now }: { row: AtWorkRow; approvals: readonly AgentApproval[]; now: number }) {
  const { user } = useSession();
  const chip = workChip(item);
  const facts = [timeText(item, now), payerLabel(item, user.id), item.resumeAt ? t('time.resumes', { when: formatRenewsAt(item.resumeAt, now) }) : ''].filter(Boolean).join(' · ');
  return (
    <>
      <ListRow
        to="/agents/runs/$runId"
        params={{ runId: item.runId }}
        leading={<AgentAvatar agent={agent} size="md" />}
        title={agent.name}
        titleExtra={<Badge tone={chip.tone}>{chip.label}</Badge>}
        description={
          <>
            <span className={item.title ? 'block truncate text-small text-ink' : 'block truncate text-small'}>{taskLabel(item)}</span>
            <span className="block truncate tabular-nums">{facts}</span>
          </>
        }
      />
      {approvals.map((a) => (
        <li key={a.id} className="px-4 py-3 sm:pl-15">
          <ApprovalCard approval={a} bare stateShown />
        </li>
      ))}
    </>
  );
}

function WorkGroup({ group: { state, rows }, approvals, now }: { group: AtWorkGroup; approvals: ReadonlyMap<string, AgentApproval[]>; now: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, SHOWN_FIRST);
  const name = t(`group.${state}`);
  return (
    <section aria-label={name} data-work-group={state} className="space-y-2">
      <h2 className="flex min-h-control-sm items-center gap-1.5 px-1 text-sm font-semibold text-ink">
        {name}
        <span className="text-small font-normal text-subtle tabular-nums">{t('count', { count: rows.length })}</span>
      </h2>
      <ListGroup>
        {shown.map((row) => (
          <WorkRow key={row.item.runId} row={row} approvals={approvals.get(row.item.runId) ?? []} now={now} />
        ))}
      </ListGroup>
      {rows.length > SHOWN_FIRST && (
        <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('less') : t('more', { count: rows.length - SHOWN_FIRST })}
        </Button>
      )}
    </section>
  );
}

export function AgentsAtWork({ groups, approvals }: { groups: readonly AtWorkGroup[]; approvals: readonly AgentApproval[] }) {
  const now = useClock();
  const byRun = new Map<string, AgentApproval[]>();
  for (const a of approvals) byRun.set(a.runId, [...(byRun.get(a.runId) ?? []), a]);
  return (
    <>
      {groups.map((group) => (
        <WorkGroup key={group.state} group={group} approvals={byRun} now={now} />
      ))}
    </>
  );
}
