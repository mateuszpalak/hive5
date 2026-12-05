import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, UserPlus } from 'lucide-react';
import type { Mention } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, Dialog, Spinner, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { MemberPicker } from '../dialogs/MemberPicker';
import { useMentionCandidates } from '../hooks';
import { isDirect } from '../format';
import type { ChannelSummary } from '../types';
import { MemberRow } from './fields';
import { chatPanelMessages } from './messages';

const { t: tr } = chatPanelMessages;

/**
 * The members of a conversation: the list, and in a channel adding (its members or managers, while it is not
 * archived) and removing (managers). A group DM only lists them: DM membership is its
 * identity (D14), and its content stays with the members (D11).
 */
export function ConversationMembers({ channel, canManage }: { channel: ChannelSummary; canManage: boolean }) {
  const { org, user } = useSession();
  const qc = useQueryClient();
  const candidates = useMentionCandidates();
  const [adding, setAdding] = useState<Mention[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const direct = isDirect(channel);
  const members = useQuery({ queryKey: chatKeys.members(channel.id), queryFn: () => chatApi.members(channel.id) });
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
    void qc.invalidateQueries({ queryKey: chatKeys.channel(channel.id) });
    void qc.invalidateQueries({ queryKey: chatKeys.members(channel.id) });
  };
  const add = useMutation({
    mutationFn: () => chatApi.addMembers(channel.id, adding),
    onSuccess: () => {
      invalidate();
      setAdding([]);
      setShowAdd(false);
      toast.success(tr('channel.added'));
    },
    onError: (err) => toast.error(tr('channel.addFailed'), { description: (err as Error).message }),
  });
  const remove = useMutation({
    mutationFn: (m: Mention) => chatApi.removeMember(channel.id, m),
    onSuccess: invalidate,
    onError: (err) => toast.error(tr('channel.removeFailed'), { description: (err as Error).message }),
  });
  const canInvite = !direct && !channel.archivedAt && (channel.isMember || canManage);

  return (
    <div className="space-y-3">
      {canInvite &&
        (showAdd ? (
          <div className="space-y-2 rounded-xl border border-border p-3">
            <MemberPicker candidates={candidates} value={adding} onChange={setAdding} exclude={(members.data ?? []).map((m) => ({ kind: m.kind, id: m.id }))} autoFocus />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setShowAdd(false)}>
                {tr('cancel')}
              </Button>
              <Button variant="primary" size="sm" disabled={!adding.length} loading={add.isPending} onClick={() => add.mutate()}>
                {adding.length > 0 ? tr('channel.addCount', { count: adding.length }) : tr('channel.add')}
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="outline" size="sm" icon={<UserPlus className="size-4" />} onClick={() => setShowAdd(true)}>
            {tr('channel.addMembers')}
          </Button>
        ))}
      {members.isLoading ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : members.isError ? (
        <p className="text-xs text-danger">{tr('membersFailed', { error: (members.error as Error).message })}</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
          {(members.data ?? []).map((m) => (
            <MemberRow
              key={`${m.kind}:${m.id}`}
              m={m}
              isMe={m.kind === 'user' && m.id === user.id}
              canRemove={!direct && canManage && !(m.kind === 'user' && m.id === user.id) && !(channel.isDefault && m.kind === 'user')}
              onRemove={() => remove.mutate({ kind: m.kind, id: m.id })}
            />
          ))}
        </ul>
      )}
      {direct && (
        <>
          {/* D14: membership of a DM is its identity: guests answer one message, nobody joins */}
          <p className="text-xs text-muted">
            {tr('dm.membership')}
            {channel.kind === 'group_dm' ? tr('dm.membershipGroup') : ''}
          </p>
          {/* D11: the content stays with the members */}
          <p className="flex gap-2 text-xs text-muted">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {tr('dm.privacy')}
          </p>
        </>
      )}
    </div>
  );
}

/** The "Members" dialog opened from the conversation header's Members button (or its "…" menu on phones). */
export function MembersDialog({ channel, canManage, open, onClose }: { channel: ChannelSummary; canManage: boolean; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title={tr('membersTitle', { count: channel.memberCount })} size="md">
      <ConversationMembers channel={channel} canManage={canManage} />
    </Dialog>
  );
}
