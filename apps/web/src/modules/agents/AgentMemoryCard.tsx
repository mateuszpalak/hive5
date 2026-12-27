import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, GraduationCap, Lock, Share2, Trash2, User, Users } from 'lucide-react';
import {
  LESSON_SUGGESTION_TAG,
  LESSON_TAG,
  knowledgeMemoriesResponseSchema,
  knowledgeMemoryResponseSchema,
  resolvedMemoryResponseSchema,
  type Id,
  type MemoryItem,
  type PendingMemoryChoice,
  errorMessage,
} from '@hive/contracts';
import { api } from '@/shell';
import { Badge, Button, ListEmpty, ListGroup, Spinner, toast } from '@/ui';
import { InspectorFold } from './agent/InspectorFold';
import { relativeTime } from './format';
import { profileMessages } from './profile.messages';

const { t } = profileMessages;

const memoryKey = (agentId: Id) => ['agents', 'memory', agentId] as const;

export function sortAgentMemories(memories: MemoryItem[]): MemoryItem[] {
  const rank = (m: MemoryItem) => (m.visibility === 'pending' ? 0 : m.visibility === 'owner' ? 1 : 2);
  return [...memories].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));
}

const isSuggestion = (m: MemoryItem) => m.visibility === 'owner' && m.owner.kind === 'agent' && m.tags.includes(LESSON_SUGGESTION_TAG);

export function AgentMemoryCard({ agentId }: { agentId: Id }) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: memoryKey(agentId),
    staleTime: 30_000,
    queryFn: () => api.get('/api/knowledge/memories', knowledgeMemoriesResponseSchema, { query: { agentId, limit: 50 } }),
  });
  const share = useMutation({
    mutationFn: (id: Id) => api.patch(`/api/knowledge/memories/${id}`, { visibility: 'team' }, knowledgeMemoryResponseSchema, { query: { agentId } }),
    onSuccess: (_res, id) => {
      toast.success(t(memories.find((m) => m.id === id)?.change ? 'memory.changeApplied' : 'memory.shared'));
      void qc.invalidateQueries({ queryKey: memoryKey(agentId) });
    },
    onError: (err) => toast.error(t('memory.shareFailed'), { description: errorMessage(err) }),
  });
  const drop = useMutation({
    mutationFn: (id: Id) => api.delete(`/api/knowledge/memories/${id}`, { query: { agentId } }),
    onSuccess: () => {
      toast.success(t('memory.dropped'));
      void qc.invalidateQueries({ queryKey: memoryKey(agentId) });
    },
    onError: (err) => toast.error(t('memory.dropFailed'), { description: errorMessage(err) }),
  });
  const resolve = useMutation({
    mutationFn: ({ id, choice }: { id: Id; choice: PendingMemoryChoice }) => api.post(`/api/knowledge/memories/${id}/resolve`, { choice }, resolvedMemoryResponseSchema),
    onSuccess: ({ memory }, { choice }) => {
      toast.success(memory && choice === 'team' && isSuggestion(memory) ? t('memory.resolved.suggested') : t(`memory.resolved.${choice}`));
      void qc.invalidateQueries({ queryKey: memoryKey(agentId) });
    },
    onError: (err) => toast.error(t('memory.resolveFailed'), { description: errorMessage(err) }),
  });
  const resolving = (id: Id, choice: PendingMemoryChoice) => resolve.isPending && resolve.variables.id === id && resolve.variables.choice === choice;
  const data = query.data;
  const memories = sortAgentMemories(data?.memories ?? []);
  const suggestions = memories.filter(isSuggestion).length;
  const privateCount = memories.filter((m) => m.visibility === 'owner' && !isSuggestion(m)).length;
  const pendingCount = memories.filter((m) => m.visibility === 'pending').length;
  const waitingCount = pendingCount + (data?.canShare ? suggestions : 0);

  return (
    <InspectorFold
      key={query.isLoading ? 'loading' : 'ready'}
      defaultOpen={waitingCount > 0}
      title={t('memory.title')}
      help={data?.canShare ? t('memory.descriptionOwner') : t('memory.description')}
      failed={query.isError}
      none={data?.memories.length === 0}
      summary={waitingCount > 0 ? <Badge tone="waiting">{t('fold.waiting', { count: waitingCount })}</Badge> : data?.memories.length}
    >
      {query.isLoading ? (
        <Spinner />
      ) : query.error ? (
        <ListEmpty className="py-6">{t('memory.loadFailed')}</ListEmpty>
      ) : memories.length === 0 ? (
        <ListEmpty className="py-6">{t('memory.empty')}</ListEmpty>
      ) : (
        <>
          {(pendingCount > 0 || (data?.canShare && (suggestions > 0 || privateCount > 0))) && (
            <div className="space-y-1 text-xs text-muted">
              {pendingCount > 0 && <p>{t('memory.pending', { count: pendingCount })}</p>}
              {data?.canShare && suggestions > 0 && <p>{t('memory.suggestions', { count: suggestions })}</p>}
              {data?.canShare && privateCount > 0 && <p>{t('memory.private', { count: privateCount })}</p>}
            </div>
          )}
          <ListGroup aria-label={t('memory.title')}>
            {memories.map((m) => (
              <li key={m.id} className="space-y-1.5 px-4 py-2.5">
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
                  {m.change && <span>{t(`memory.change.${m.change.kind}`)}</span>}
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
                        {data?.canShare ? t('memory.saveForTeam') : t('memory.suggestToOwner')}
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
          </ListGroup>
        </>
      )}
    </InspectorFold>
  );
}
