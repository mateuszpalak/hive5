import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, Share2, Users } from 'lucide-react';
import type { Id, MemoryItem } from '@hive/contracts';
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
  const data = query.data;
  const memories = sortAgentMemories(data?.memories ?? []);
  const privateCount = memories.filter((m) => m.visibility === 'owner').length;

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
                    {m.visibility === 'owner' ? (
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
                    {data?.canShare && m.visibility === 'owner' && (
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
