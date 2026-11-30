import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import type { ChatMessageSlotProps } from '@/shell';
import { Badge, Button } from '@/ui';
import { usePendingApprovals } from './api';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

/** `workflow_approval` system post (approval DM of a gate): its run, node and gate approval ids. */
export function gateRefOf(m: Pick<ChatMessageSlotProps, 'author' | 'metadata'>): { runId: string; nodeId: string; approvalId: string } | null {
  const md = m.metadata;
  if (m.author.kind !== 'system' || md['kind'] !== 'workflow_approval') return null;
  const runId = md['workflowRunId'];
  const nodeId = md['workflowNodeId'];
  const approvalId = md['approvalId'];
  return typeof runId === 'string' && typeof nodeId === 'string' && typeof approvalId === 'string' ? { runId, nodeId, approvalId } : null;
}

/**
 * Slot `chat.message.after`: a workflow gate posted into the chat gets a summary card only. Gates
 * are decided on their run page, where the rules, checklist and other approvers are visible
 * (same rule as the Dashboard and the Inbox), hence "Open and decide", never buttons here.
 */
export function ChatGateCard(props: ChatMessageSlotProps) {
  const ref = gateRefOf(props);
  if (!ref) return null;
  return <GateSummary {...ref} />;
}

function GateSummary({ runId, nodeId, approvalId }: { runId: string; nodeId: string; approvalId: string }) {
  const navigate = useNavigate();
  const { data, isLoading } = usePendingApprovals();
  const pending = data?.find((a) => a.id === approvalId);
  const open = () => void navigate({ to: '/workflows/runs/$runId', params: { runId }, search: { gate: nodeId } });
  if (isLoading) return null;
  if (!pending)
    return (
      <p className="mt-1.5 flex max-w-2xl items-center gap-2 rounded-lg border border-border bg-surface-2/60 px-3 py-1.5 text-sm text-muted">
        <ShieldCheck className="size-4 shrink-0 text-subtle" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{t('theGateIsNoLonger')}</span>
        <button type="button" onClick={open} className="shrink-0 text-xs font-medium text-link underline-offset-2 hover:underline">
          {t('openTheRun')}
        </button>
      </p>
    );
  return (
    <section aria-label={t('approvalGate', { title: pending.title })} className="mt-1.5 flex max-w-2xl flex-wrap items-center gap-3 rounded-xl border border-border bg-surface p-3 shadow-raised">
      <ShieldCheck className="size-5 shrink-0 text-waiting-ink" aria-hidden />
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate font-medium text-fg">{pending.title}</p>
        <p className="truncate text-xs text-muted">
          <Badge tone="waiting" className="mr-1.5">
            {t('waitingForYou')}
          </Badge>
          {t('gateOf', { workflow: pending.workflowName })}
          {pending.requiredArtifacts.length ? t('requires', { artifacts: pending.requiredArtifacts.join(', ') }) : ''}
        </p>
      </div>
      <Button size="sm" variant="primary" icon={<ArrowRight className="size-4" />} onClick={open}>
        {t('openAndDecide')}
      </Button>
    </section>
  );
}
