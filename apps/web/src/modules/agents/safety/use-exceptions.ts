import { useQuery } from '@tanstack/react-query';
import { autonomyViewSchema, type AutonomyLevel, type AutonomyScope, type Id } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { useAgents } from '../api';
import { autonomyKeys } from '../autonomy';
import { useChainChannels } from '../use-limit-cards';

const MAX_PLACES_CHECKED = 50;
const EXCEPTION_SCOPES = ['project', 'agent', 'channel'] as const satisfies readonly AutonomyScope[];
type ExceptionScope = (typeof EXCEPTION_SCOPES)[number];

export interface AutonomyException {
  id: Id;
  scope: ExceptionScope;
  name: string;
  level: AutonomyLevel;
  onlyMe: boolean;
}

interface CheckedPlaces {
  found: AutonomyException[];
  allChecked: boolean;
}

const isExceptionScope = (scope: AutonomyScope): scope is ExceptionScope => EXCEPTION_SCOPES.some((s) => s === scope);

async function readExceptions(projects: readonly Id[], agents: readonly Id[], channels: readonly Id[]): Promise<CheckedPlaces> {
  const longest = Math.max(projects.length, agents.length, channels.length);
  const views = await Promise.all(
    Array.from({ length: Math.min(longest, MAX_PLACES_CHECKED) }, (_, i) =>
      api.get('/api/agents/autonomy', autonomyViewSchema, {
        query: { ...(projects[i] ? { projectId: projects[i] } : {}), ...(agents[i] ? { agentId: agents[i] } : {}), ...(channels[i] ? { channelId: channels[i] } : {}) },
      }),
    ),
  );
  const found = views.flatMap((view) =>
    view.settings.flatMap(({ id, scope, scopeName, level, userId }) => (isExceptionScope(scope) ? [{ id, scope, name: scopeName ?? '', level, onlyMe: userId !== null }] : [])),
  );
  return { found, allChecked: longest <= MAX_PLACES_CHECKED };
}

export function useAutonomyExceptions(enabled: boolean) {
  const { org, projects } = useSession();
  const agents = useAgents();
  const channels = useChainChannels();
  const projectIds = projects.map((p) => p.id);
  const agentIds = (agents.data ?? []).map((a) => a.id);
  const channelIds = (channels.data ?? []).map((c) => c.id);
  const places = useQuery({
    queryKey: [...autonomyKeys.all, org.id, 'exceptions', projectIds, agentIds, channelIds],
    enabled: enabled && !agents.isLoading && !channels.isLoading,
    queryFn: () => readExceptions(projectIds, agentIds, channelIds),
  });
  const listsFailed = agents.isError || channels.isError;
  return { data: places.data, incomplete: listsFailed || places.isError || places.data?.allChecked === false, agents: agents.data ?? [] };
}
