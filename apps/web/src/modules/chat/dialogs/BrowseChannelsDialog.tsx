import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Hash, Lock, Plus, Search, Users } from 'lucide-react';
import { useSession } from '@/shell';
import { Badge, Button, Dialog, EmptyState, Input, Spinner, Switch, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import type { ChannelSummary } from '../types';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

export function BrowseChannelsDialog({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: () => void }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  // archived channels (TTL or by hand) are left out of the sidebar and ⌘K — this is the way back
  const [archived, setArchived] = useState(false);
  const list = useQuery({ queryKey: chatKeys.browse(org.id, q.trim(), archived), queryFn: () => chatApi.browse(q.trim(), archived), enabled: open, placeholderData: (prev) => prev });

  const go = (c: ChannelSummary) => {
    onClose();
    void navigate({ to: '/chat/$channelId', params: { channelId: c.id } });
  };
  const join = useMutation({
    mutationFn: (c: ChannelSummary) => chatApi.join(c.id),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      toast.success(tr('browse.joined', { name: c.name }));
      go(c);
    },
    onError: (err) => toast.error(tr('browse.joinFailed'), { description: (err as Error).message }),
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={tr('browse.title')}
      description={tr('browse.description')}
      footer={
        <Button
          variant="outline"
          icon={<Plus className="size-4" />}
          onClick={() => {
            onClose();
            onCreate();
          }}
        >
          {tr('browse.create')}
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('browse.search')} className="pl-9" data-autofocus />
        </div>
        <label className="flex items-center gap-2 text-sm text-muted">
          <Switch checked={archived} onChange={setArchived} label={tr('browse.showArchived')} />
          {tr('browse.showArchived')}
        </label>
        {list.isLoading ? (
          <div className="grid place-items-center py-10">
            <Spinner />
          </div>
        ) : !list.data?.length ? (
          <EmptyState icon={<Hash />} title={tr('browse.empty')} description={q ? tr('browse.tryOther') : archived ? tr('browse.noneArchived') : tr('browse.createFirst')} />
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {list.data.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-3 py-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-muted">{c.kind === 'private' ? <Lock className="size-4" /> : <Hash className="size-4" />}</span>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => go(c)}>
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{c.name}</span>
                    {c.archivedAt && (
                      <Badge>
                        <Archive className="size-3" /> {tr('browse.archive')}
                      </Badge>
                    )}
                  </span>
                  <span className="flex items-center gap-1.5 truncate text-xs text-muted">
                    <Users className="size-3" /> {tr('browse.members', { count: c.memberCount })}
                    {c.topic && <span className="truncate">· {c.topic}</span>}
                  </span>
                </button>
                {c.isMember || c.archivedAt ? (
                  <Button size="sm" variant="ghost" onClick={() => go(c)}>
                    {tr('browse.open')}
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" loading={join.isPending && join.variables?.id === c.id} onClick={() => join.mutate(c)}>
                    {tr('browse.join')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
