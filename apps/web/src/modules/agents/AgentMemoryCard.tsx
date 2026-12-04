import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, GraduationCap, Lock, Share2, Trash2, User, Users } from 'lucide-react';
import { LESSON_SUGGESTION_TAG, LESSON_TAG, type Id, type MemoryItem, type PendingMemoryChoice } from '@hive/contracts';
import { api } from '@/shell';
import { Badge, Button, Card, CardHeader, Spinner, toast } from '@/ui';
import { relativeTime } from './format';
import { profileMessages } from './profile.messages';

const { t } = profileMessages;

interface AgentMemoriesResponse {
  memories: MemoryItem[];
  /** the viewer is the agent's owner: sees owner-only memories and may share them */
  canShare?: boolean;
}

const memoryKey = (agentId: Id) => ['agents', 'memory', agentId] as const;

/** entries waiting for the viewer's decision first (PLQ-610), then owner-only ones, newest first within each group */
export function sortAgentMemories(memories: MemoryItem[]): MemoryItem[] {
  const rank = (m: MemoryItem) => (m.visibility === 'pending' ? 0 : m.visibility === 'owner' ? 1 : 2);
  return [...memories].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));
}

/**
 * PLQ-414: the agent's long-term memory. New memories are shared with the team (everyone who calls
 * the agent); memories from before that change stay private to the owner until the owner shares
 * them ("Share with the team"). Others see only the shared ones.
 */
export function AgentMemoryCard({ agentId }: { agentId: Id }) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: memoryKey(agentId),
    staleTime: 30_000,
    queryFn: () => api.get<AgentMemoriesResponse>('/api/knowledge/memories', { query: { agentId, limit: 50 } }),
  });
  const share = useMutation({
    mutationFn: (id: Id) => api.patch<{ memory: MemoryItem }>(`/api/knowledge/memories/${id}`, { visibility: 'team' }, { query: { agentId } }),
    onSuccess: () => {
      toast.success(t('memory.shared'));
      void qc.invalidateQueries({ queryKey: memoryKey(agentId) });
    },
    onError: (err) => toast.error(t('memory.shareFailed'), { description: (err as Error).message }),
  });
  // a lesson somebody suggested from a 👎; the owner accepts (shares) or drops it
  const drop = useMutation({
    mutationFn: (id: Id) => api.delete(`/api/knowledge/memories/${id}`, { query: { agentId } }),
    onSuccess: () => {
      toast.success(t('memory.dropped'));
      void qc.invalidateQueries({ queryKey: memoryKey(agentId) });
    },
    onError: (err) => toast.error(t('memory.dropFailed'), { description: (err as Error).message }),
  });
  // PLQ-610 (D66): an entry the agent kept from my private conversation; only I see it and decide
  const resolve = useMutation({
    mutationFn: ({ id, choice }: { id: Id; choice: PendingMemoryChoice }) => api.post<{ memory: MemoryItem | null }>(`/api/knowledge/memories/${id}/resolve`, { choice }),
    onSuccess: (_res, { choice }) => {
      toast.success(t(`memory.resolved.${choice}`));
      void qc.invalidateQueries({ queryKey: memoryKey(agentId) });
    },
    onError: (err) => toast.error(t('memory.resolveFailed'), { description: (err as Error).message }),
  });
  const resolving = (id: Id, choice: PendingMemoryChoice) => resolve.isPending && resolve.variables.id === id && resolve.variables.choice === choice;
  const data = query.data;
  const memories = sortAgentMemories(data?.memories ?? []);
  const isSuggestion = (m: MemoryItem) => m.visibility === 'owner' && m.tags.includes(LESSON_SUGGESTION_TAG);
  const suggestions = memories.filter(isSuggestion).length;
  const privateCount = memories.filter((m) => m.visibility === 'owner' && !isSuggestion(m)).length;
  const pendingCount = memories.filter((m) => m.visibility === 'pending').length;

  return (
    <Card>
      <CardHeader title={t('memory.title')} description={data?.canShare ? t('memory.descriptionOwner') : t('memory.description')} />
      <div className="p-4">
        {query.isLoading ? (
          <Spinner />
        ) : query.error ? (
          <p className="text-sm text-muted">{t('memory.loadFailed')}</p>
        ) : memories.length === 0 ? (
          <p className="text-sm text-muted">{t('memory.empty')}</p>
        ) : (
          <>
            {pendingCount > 0 && <p className="mb-2 text-xs text-muted">{t('memory.pending', { count: pendingCount })}</p>}
            {data?.canShare && suggestions > 0 && <p className="mb-2 text-xs text-muted">{t('memory.suggestions', { count: suggestions })}</p>}
            {data?.canShare && privateCount > 0 && <p className="mb-2 text-xs text-muted">{t('memory.private', { count: privateCount })}</p>}
            <ul className="divide-y divide-border">
              {memories.map((m) => (
                <li key={m.id} className="space-y-1.5 py-2.5 first:pt-0 last:pb-0">
                  <p className="line-clamp-4 text-sm whitespace-pre-wrap break-words">{m.content}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-subtle">
                    <span>{relativeTime(m.createdAt)}</span>
                    {m.tags.includes(LESSON_TAG) && (
                      <Badge tone="neutral" dot={false}>
                        <GraduationCap className="size-3" aria-hidden />
                        {t('memory.lesson')}
                      </Badge>
                    )}
                    {m.visibility === 'pending' ? (
                      <Badge tone="waiting">{t('memory.pendingBadge')}</Badge>
                    ) : isSuggestion(m) ? (
                      <Badge tone="waiting">{t('memory.suggestion')}</Badge>
                    ) : m.visibility === 'owner' ? (
                      <Badge tone="warning" dot={false}>
                        <Lock className="size-3" aria-hidden />
                        {t('memory.privateBadge')}
                      </Badge>
                    ) : (
                      <Badge tone="neutral" dot={false}>
                        <Users className="size-3" aria-hidden />
                        {t('memory.team')}
                      </Badge>
                    )}
                    {m.visibility === 'pending' && (
                      <span className="ml-auto flex flex-wrap gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Trash2 className="size-3.5" />}
                          loading={resolving(m.id, 'discard')}
                          disabled={resolve.isPending}
                          onClick={() => resolve.mutate({ id: m.id, choice: 'discard' })}
                        >
                          {t('memory.discard')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<User className="size-3.5" />}
                          loading={resolving(m.id, 'personal')}
                          disabled={resolve.isPending}
                          onClick={() => resolve.mutate({ id: m.id, choice: 'personal' })}
                        >
                          {t('memory.keepPersonal')}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<Users className="size-3.5" />}
                          loading={resolving(m.id, 'team')}
                          disabled={resolve.isPending}
                          onClick={() => resolve.mutate({ id: m.id, choice: 'team' })}
                        >
                          {t('memory.saveForTeam')}
                        </Button>
                      </span>
                    )}
                    {data?.canShare && isSuggestion(m) && (
                      <span className="ml-auto flex gap-1">
                        <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} loading={drop.isPending && drop.variables === m.id} onClick={() => drop.mutate(m.id)}>
                          {t('reject')}
                        </Button>
                        <Button size="sm" variant="outline" icon={<Check className="size-3.5" />} loading={share.isPending && share.variables === m.id} onClick={() => share.mutate(m.id)}>
                          {t('approve')}
                        </Button>
                      </span>
                    )}
                    {data?.canShare && m.visibility === 'owner' && !isSuggestion(m) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="ml-auto"
                        icon={<Share2 className="size-3.5" />}
                        loading={share.isPending && share.variables === m.id}
                        onClick={() => share.mutate(m.id)}
                      >
                        {t('memory.share')}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}
