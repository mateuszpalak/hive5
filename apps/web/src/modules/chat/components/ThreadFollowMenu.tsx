import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Check, Eye } from 'lucide-react';
import type { Id, ThreadSubscriptionState } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { Button, Menu, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import type { ThreadData } from '../types';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

const LABELS = lazyRecord(['following', 'muted', 'none'] as const satisfies readonly ThreadSubscriptionState[], (s) => tr(`follow.${s}`));

/** Follow / mute a thread (PLAN §15.1 p.6). You follow automatically when you post or are mentioned. */
export function ThreadFollowMenu({ rootId, state }: { rootId: Id; state: ThreadSubscriptionState }) {
  const qc = useQueryClient();
  const set = (next: ThreadSubscriptionState) => {
    const key = chatKeys.thread(rootId);
    const before = qc.getQueryData<ThreadData>(key)?.subscription;
    qc.setQueryData<ThreadData>(key, (d) => (d ? { ...d, subscription: { state: next, explicit: true } } : d));
    void chatApi.setThreadSubscription(rootId, next).catch((err: Error) => {
      qc.setQueryData<ThreadData>(key, (d) => (d ? { ...d, ...(before ? { subscription: before } : {}) } : d));
      toast.error(tr('follow.failed'), { description: err.message });
    });
  };
  const item = (s: ThreadSubscriptionState, label: string, hint: string, icon: ReactNode) => ({
    label: (
      <span className="flex flex-col">
        <span>{label}</span>
        <span className="text-xs text-subtle">{hint}</span>
      </span>
    ),
    icon: state === s ? <Check /> : icon,
    onSelect: () => set(s),
  });
  return (
    <Menu
      align="end"
      items={[
        item('following', tr('follow.follow'), tr('follow.followHint'), <Eye />),
        item('none', tr('follow.unfollow'), tr('follow.unfollowHint'), <Bell />),
        item('muted', tr('follow.mute'), tr('follow.muteHint'), <BellOff />),
      ]}
      trigger={(p) => (
        <Button {...p} variant={state === 'following' ? 'secondary' : 'ghost'} size="sm" className="gap-1 px-2 text-xs" aria-label={tr('follow.label', { state: LABELS[state] })}>
          {state === 'muted' ? <BellOff className="size-3.5" /> : state === 'following' ? <Eye className="size-3.5" /> : <Bell className="size-3.5" />}
          {LABELS[state]}
        </Button>
      )}
    />
  );
}
