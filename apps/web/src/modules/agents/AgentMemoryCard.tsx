import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, GraduationCap, Lock, Share2, Trash2, Users } from 'lucide-react';
import { LESSON_SUGGESTION_TAG, LESSON_TAG, type Id, type MemoryItem } from '@hive/contracts';
import { api } from '@/shell';
import { Badge, Button, Card, CardHeader, Spinner, toast } from '@/ui';
import { relativeTime } from './format';

interface AgentMemoriesResponse {
  memories: MemoryItem[];
  /** the viewer is the agent's owner: sees owner-only memories and may share them */
  canShare?: boolean;
}

const memoryKey = (agentId: Id) => ['agents', 'memory', agentId] as const;

/** owner-only memories first (they need a decision), newest first within each group */
export function sortAgentMemories(memories: MemoryItem[]): MemoryItem[] {
  return [...memories].sort((a, b) => Number(b.visibility === 'owner') - Number(a.visibility === 'owner') || b.createdAt.localeCompare(a.createdAt));
}

/**
 * PLQ-414: the agent's long-term memory. New memories are shared with the team (everyone who calls
 * the agent); memories from before that change stay private to the owner until the owner shares
 * them („Udostępnij zespołowi”). Others see only the shared ones.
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
      toast.success('Udostępniono zespołowi');
      void qc.invalidateQueries({ queryKey: memoryKey(agentId) });
    },
    onError: (err) => toast.error('Nie udało się udostępnić', { description: (err as Error).message }),
  });
  // a lesson somebody suggested from a 👎 — the owner accepts (shares) or drops it
  const drop = useMutation({
    mutationFn: (id: Id) => api.delete(`/api/knowledge/memories/${id}`, { query: { agentId } }),
    onSuccess: () => {
      toast.success('Odrzucono sugestię');
      void qc.invalidateQueries({ queryKey: memoryKey(agentId) });
    },
    onError: (err) => toast.error('Nie udało się odrzucić', { description: (err as Error).message }),
  });
  const data = query.data;
  const memories = sortAgentMemories(data?.memories ?? []);
  const isSuggestion = (m: MemoryItem) => m.visibility === 'owner' && m.tags.includes(LESSON_SUGGESTION_TAG);
  const suggestions = memories.filter(isSuggestion).length;
  const privateCount = memories.filter((m) => m.visibility === 'owner' && !isSuggestion(m)).length;

  return (
    <Card>
      <CardHeader
        title="Pamięć agenta"
        description={
          data?.canShare
            ? 'Nowe wpisy widzi cały zespół, który rozmawia z agentem. Wpisy sprzed tej zmiany są prywatne — udostępnij te, które mają być wspólne.'
            : 'Wspólna pamięć agenta — korzysta z niej każdy, kto go wywołuje.'
        }
      />
      <div className="p-4">
        {query.isLoading ? (
          <Spinner />
        ) : query.error ? (
          <p className="text-sm text-muted">Nie udało się wczytać pamięci agenta.</p>
        ) : memories.length === 0 ? (
          <p className="text-sm text-muted">Agent jeszcze niczego nie zapamiętał.</p>
        ) : (
          <>
            {data?.canShare && suggestions > 0 && (
              <p className="mb-2 text-xs text-muted">
                {suggestions === 1 ? '1 lekcja od zespołu czeka' : `${suggestions} lekcje od zespołu czekają`} na Twoją decyzję — agent zacznie z nich korzystać po zatwierdzeniu.
              </p>
            )}
            {data?.canShare && privateCount > 0 && (
              <p className="mb-2 text-xs text-muted">
                {privateCount === 1 ? '1 wpis jest prywatny' : `${privateCount} wpisy prywatne`} — widzisz je tylko Ty i tylko Twoje przebiegi z nich korzystają.
              </p>
            )}
            <ul className="divide-y divide-border">
              {memories.map((m) => (
                <li key={m.id} className="space-y-1.5 py-2.5 first:pt-0 last:pb-0">
                  <p className="line-clamp-4 text-sm whitespace-pre-wrap break-words">{m.content}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-subtle">
                    <span>{relativeTime(m.createdAt)}</span>
                    {m.tags.includes(LESSON_TAG) && (
                      <Badge tone="accent" dot={false}>
                        <GraduationCap className="size-3" aria-hidden />
                        Lekcja
                      </Badge>
                    )}
                    {isSuggestion(m) ? (
                      <Badge tone="warning" dot={false}>
                        Sugestia — czeka na Ciebie
                      </Badge>
                    ) : m.visibility === 'owner' ? (
                      <Badge tone="warning" dot={false}>
                        <Lock className="size-3" aria-hidden />
                        Prywatny (tylko właściciel)
                      </Badge>
                    ) : (
                      <Badge tone="neutral" dot={false}>
                        <Users className="size-3" aria-hidden />
                        Zespół
                      </Badge>
                    )}
                    {data?.canShare && isSuggestion(m) && (
                      <span className="ml-auto flex gap-1">
                        <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} loading={drop.isPending && drop.variables === m.id} onClick={() => drop.mutate(m.id)}>
                          Odrzuć
                        </Button>
                        <Button size="sm" variant="outline" icon={<Check className="size-3.5" />} loading={share.isPending && share.variables === m.id} onClick={() => share.mutate(m.id)}>
                          Zatwierdź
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
                        Udostępnij zespołowi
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
