import type { ChatMessageSlotProps } from '@/shell';
import { useChannelApprovals } from './api';
import { ApprovalCard } from './ApprovalCard';
import type { AgentApproval } from './types';

/** The approvals of the agent turn behind this reply: same agent, answering the same trigger. */
export function approvalsForMessage(approvals: readonly AgentApproval[], m: Pick<ChatMessageSlotProps, 'author' | 'metadata'>): AgentApproval[] {
  const trigger = m.metadata['inReplyTo'];
  const runId = m.metadata['runId'];
  if (m.author.kind !== 'agent' || !m.author.id) return [];
  return approvals
    .filter((a) => a.agentId === m.author.id && ((typeof runId === 'string' && a.runId === runId) || (typeof trigger === 'string' && a.chat?.triggerMessageId === trigger)))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Slot `chat.message.after` (idea F2): the agent's requests for a decision appear in the
 * conversation, right under its (streaming) reply, instead of only on the run page.
 */
export function ChatApprovals(props: ChatMessageSlotProps) {
  if (props.author.kind !== 'agent') return null;
  return <ChatApprovalsFor {...props} />;
}

function ChatApprovalsFor(props: ChatMessageSlotProps) {
  const { data } = useChannelApprovals(props.channelId);
  const mine = approvalsForMessage(data ?? [], props);
  if (!mine.length) return null;
  return (
    <div className="mt-1.5 max-w-2xl space-y-1.5">
      {mine.map((a) => (
        <ApprovalCard key={a.id} approval={a} inChat />
      ))}
    </div>
  );
}
