import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, Share2, X } from 'lucide-react';
import { runSharesResponseSchema, type AgentRunDetails, type Id, type RunShare, type RunShareRequest, type RunSharesResponse } from '@hive/contracts';
import { api, useOrgMembers, useSession } from '@/shell';
import { Avatar, Button, Dialog, Field, Select, toast } from '@/ui';
import { runShareMessages } from './run-share.messages';

const { t } = runShareMessages;

const sharesKey = (runId: Id) => ['agents', 'run', runId, 'shares'] as const;

/** PLQ-615: who the run is shared with (only for people who read its content) */
export function useRunShares(runId: Id, enabled: boolean) {
  return useQuery({ queryKey: sharesKey(runId), enabled, retry: false, queryFn: () => api.get(`/api/agents/runs/${runId}/shares`, runSharesResponseSchema) });
}

function useShareRun(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: RunShareRequest) => api.post<{ share: RunShare }>(`/api/agents/runs/${runId}/shares`, body),
    onSettled: () => qc.invalidateQueries({ queryKey: sharesKey(runId) }),
  });
}

function useUnshareRun(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (shareId: Id) => api.delete(`/api/agents/runs/${runId}/shares/${shareId}`),
    onSettled: () => qc.invalidateQueries({ queryKey: sharesKey(runId) }),
  });
}

/**
 * PLQ-615 (D66 a2): "Share" in the run page header. The person who started the run (or its
 * executor) shares it with a person or with the channel it answered in, and takes a share back.
 * Someone the run is shared with sees who else reads it. Nothing for a DM run (D11).
 */
export function RunShareButton({ run }: { run: Pick<AgentRunDetails, 'id' | 'actingUserId' | 'executorUserId'> }) {
  const [open, setOpen] = useState(false);
  const shares = useRunShares(run.id, true);
  const data = shares.data;
  if (!data || (!data.canShare && data.shares.length === 0)) return null;
  const count = data.shares.length;
  return (
    <>
      <Button variant="ghost" size="sm" icon={<Share2 className="size-3.5" />} onClick={() => setOpen(true)} data-testid="run-share">
        {count > 0 ? t('buttonShared', { count }) : t('button')}
      </Button>
      <RunShareDialog open={open} onClose={() => setOpen(false)} run={run} data={data} />
    </>
  );
}

function RunShareDialog({ open, onClose, run, data }: { open: boolean; onClose: () => void; run: Pick<AgentRunDetails, 'id' | 'actingUserId' | 'executorUserId'>; data: RunSharesResponse }) {
  const { user } = useSession();
  const members = useOrgMembers();
  const share = useShareRun(run.id);
  const unshare = useUnshareRun(run.id);
  const [person, setPerson] = useState('');
  const taken = new Set<Id>([run.actingUserId, ...(run.executorUserId ? [run.executorUserId] : []), user.id, ...data.shares.flatMap((s) => (s.userId ? [s.userId] : []))]);
  const people = (members.data?.members ?? [])
    .filter((m) => !taken.has(m.userId))
    .map((m) => ({ id: m.userId, name: m.user.name || m.user.email }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const channelShared = data.channel !== null && data.shares.some((s) => s.channelId === data.channel?.id);
  const failed = (title: string) => (err: unknown) => toast.error(title, { description: (err as Error).message });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={data.canShare ? t('title') : t('titleReadOnly')}
      description={data.canShare ? t('help') : t('readOnly')}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('close')}
        </Button>
      }
    >
      <div className="space-y-5">
        {data.canShare && (
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              if (!person) return;
              share.mutate({ userId: person }, { onSuccess: () => setPerson(''), onError: failed(t('shareFailed')) });
            }}
          >
            <Field label={t('person')} className="min-w-0 flex-1">
              {(field) => (
                <Select {...field} value={person} onChange={(e) => setPerson(e.target.value)} data-testid="run-share-person">
                  <option value="">{t('personPlaceholder')}</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Button type="submit" variant="primary" disabled={!person} loading={share.isPending && share.variables && 'userId' in share.variables}>
              {t('share')}
            </Button>
          </form>
        )}

        {data.canShare && data.channel && !channelShared && (
          <div className="space-y-1.5">
            <Button
              variant="outline"
              icon={<Hash className="size-4" />}
              loading={share.isPending && share.variables && 'channelId' in share.variables}
              onClick={() => data.channel && share.mutate({ channelId: data.channel.id }, { onError: failed(t('shareFailed')) })}
              data-testid="run-share-channel"
            >
              {t('channel', { name: data.channel.name })}
            </Button>
            <p className="text-xs text-muted">{t('channelHelp', { name: data.channel.name })}</p>
          </div>
        )}

        <div>
          <p className="mb-2 text-sm font-medium text-fg">{t('sharedWith')}</p>
          {data.shares.length === 0 ? (
            <p className="text-sm text-muted">{t('nobody')}</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface" data-testid="run-share-list">
              {data.shares.map((s) => {
                const name = s.name ?? t('unknown');
                return (
                  <li key={s.id} className="flex min-h-control-md items-center gap-3 px-3 py-1.5">
                    {s.channelId ? (
                      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-2 text-muted">
                        <Hash className="size-4" />
                      </span>
                    ) : (
                      <Avatar name={name} src={(s.userId && members.data?.members.find((m) => m.userId === s.userId)?.user.avatarUrl) || null} size="sm" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-sm">{s.channelId ? `#${name}` : name}</span>
                    {data.canShare && (
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<X className="size-3.5" />}
                        aria-label={t('removeLabel', { name: s.channelId ? `#${name}` : name })}
                        loading={unshare.isPending && unshare.variables === s.id}
                        onClick={() => unshare.mutate(s.id, { onError: failed(t('removeFailed')) })}
                      >
                        {t('remove')}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Dialog>
  );
}
