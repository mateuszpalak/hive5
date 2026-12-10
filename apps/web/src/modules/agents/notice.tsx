import { useEffect, useState } from 'react';
import type { Id } from '@hive/contracts';
import type { IslandNotice, NoticeSlotProps } from '@/shell';
import { agentStatus, StatusMark } from '@/ui';
import { useAgents, useApprovals } from './api';
import { ApprovalCard } from './ApprovalCard';
import { AgentAvatar } from './components';
import type { AgentApproval } from './types';
import { agentsMessages } from './messages';

function runIdOf(notice: IslandNotice): Id | null {
  if (notice.kind !== 'approval' || !notice.link) return null;
  if (/[?&]limitPause=/.test(notice.link)) return null;
  if (/[?&]plan=/.test(notice.link)) return null;
  return /^\/agents\/runs\/([^/?#]+)/.exec(notice.link)?.[1] ?? null;
}

export function pendingApprovalForRun(approvals: readonly AgentApproval[] | undefined, runId: Id): AgentApproval | null {
  return (approvals ?? []).filter((a) => a.runId === runId && a.status === 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

export function ApprovalNoticeAvatar({ notice }: NoticeSlotProps) {
  const runId = runIdOf(notice);
  return runId ? <RunAgentAvatar runId={runId} /> : null;
}

function RunAgentAvatar({ runId }: { runId: Id }) {
  const { data: approvals } = useApprovals();
  const { data: agents } = useAgents();
  const approval = pendingApprovalForRun(approvals, runId);
  const agent = approval ? agents?.find((a) => a.id === approval.agentId) : undefined;
  if (!agent) return null;
  return (
    <span className="relative grid">
      <AgentAvatar agent={agent} size="sm" />
      <StatusMark status={agentStatus(agent)} className="absolute -right-1.5 -bottom-1 grid size-4 place-items-center rounded-full bg-sidebar text-[10px] ring-2 ring-sidebar" />
    </span>
  );
}

export function ApprovalNoticeActions({ notice, onResolved }: NoticeSlotProps) {
  const runId = runIdOf(notice);
  return runId ? <RunApproval runId={runId} onResolved={onResolved} /> : null;
}

function RunApproval({ runId, onResolved }: { runId: Id; onResolved: () => void }) {
  const q = useApprovals();
  const approval = pendingApprovalForRun(q.data, runId);
  const [checked, setChecked] = useState(false);
  const { refetch } = q;
  useEffect(() => {
    let live = true;
    void refetch().finally(() => live && setChecked(true));
    return () => {
      live = false;
    };
  }, [refetch, runId]);

  if (approval) {
    return (
      <div data-notice-replaces-body>
        <ApprovalCard approval={approval} bare inChat onDecided={onResolved} />
      </div>
    );
  }
  if (!checked) return null;
  return <p className="text-sm text-muted">{agentsMessages.t('notice.resolved')}</p>;
}
