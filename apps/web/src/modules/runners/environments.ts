import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LIVE_ENVIRONMENT_STATES,
  repoEnvironmentCommandsSchema,
  repoEnvironmentResponseSchema,
  repoEnvironmentsResponseSchema,
  runEnvironmentResponseSchema,
  type Id,
  type RepoEnvironment,
  type RepoEnvironmentCommands,
  type RunEnvironment,
} from '@hive/contracts';
import { api, useSession } from '@/shell';

const RUN_POLL_MS = 3000;
const POLLS_BEFORE_NONE = 3;

const keys = {
  list: (orgId: string) => ['runners', 'environments', orgId] as const,
  run: (runId: string) => ['runners', 'run-environment', runId] as const,
};

export function useEnvironments() {
  const { org } = useSession();
  return useQuery({ queryKey: keys.list(org.id), queryFn: async () => (await api.get('/api/runners/environments', repoEnvironmentsResponseSchema)).environments });
}

type Change = { repoId: Id } & ({ save: RepoEnvironmentCommands } | { remove: true } | { allow: string } | { withdraw: true });

function send(change: Change) {
  const url = `/api/runners/repos/${change.repoId}/environment`;
  if ('save' in change) return api.put(url, change.save, repoEnvironmentResponseSchema);
  if ('remove' in change) return api.delete(url, repoEnvironmentResponseSchema);
  if ('allow' in change) return api.put(`${url}/consent`, { fingerprint: change.allow }, repoEnvironmentResponseSchema);
  return api.delete(`${url}/consent`, repoEnvironmentResponseSchema);
}

export function useChangeEnvironment() {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({ mutationFn: send, onSettled: () => qc.invalidateQueries({ queryKey: keys.list(org.id) }) });
}

export function runPollInterval(environment: RunEnvironment | null | undefined, active: boolean, polls: number): number | false {
  if (!active) return false;
  if (!environment) return polls < POLLS_BEFORE_NONE ? RUN_POLL_MS : false;
  return LIVE_ENVIRONMENT_STATES.includes(environment.state) ? RUN_POLL_MS : false;
}

export function useRunEnvironment(runId: Id, active: boolean) {
  return useQuery({
    queryKey: [...keys.run(runId), active],
    queryFn: async () => (await api.get(`/api/runners/runs/${runId}/environment`, runEnvironmentResponseSchema)).environment,
    placeholderData: (previous) => previous,
    refetchInterval: (query) => runPollInterval(query.state.data, active, query.state.dataUpdateCount),
  });
}

export interface EnvironmentDraft {
  setup: string;
  start: string;
  port: string;
  healthPath: string;
  variables: string;
  browser: boolean;
  checks: string;
}

const checkLines = (checks: RepoEnvironmentCommands['checks']): string => checks.map((c) => `${c.name}: ${c.command}`).join('\n');

function readCheckLines(text: string): { name: string; command: string }[] {
  const lines = text.split('\n').filter((line) => line.trim());
  return lines.map((line) => {
    const colon = line.indexOf(':');
    return colon < 0 ? { name: '', command: line.trim() } : { name: line.slice(0, colon).trim(), command: line.slice(colon + 1).trim() };
  });
}

export function environmentDraft(e: RepoEnvironment | null): EnvironmentDraft {
  return e
    ? { setup: e.setup ?? '', start: e.start, port: String(e.port), healthPath: e.healthPath, variables: e.variables.join(' '), browser: e.browser, checks: checkLines(e.checks) }
    : { setup: '', start: '', port: '3000', healthPath: '/', variables: '', browser: false, checks: '' };
}

export type EnvironmentDraftField = keyof EnvironmentDraft;

export function readEnvironmentDraft(draft: EnvironmentDraft): { commands: RepoEnvironmentCommands } | { invalid: Set<EnvironmentDraftField> } {
  const parsed = repoEnvironmentCommandsSchema.safeParse({
    setup: draft.setup.trim() || null,
    start: draft.start,
    port: Number(draft.port),
    healthPath: draft.healthPath.trim() || '/',
    variables: draft.variables.split(/[\s,]+/).filter(Boolean),
    browser: draft.browser,
    checks: readCheckLines(draft.checks),
  });
  return parsed.success ? { commands: parsed.data } : { invalid: new Set(parsed.error.issues.map((i) => i.path[0] as EnvironmentDraftField)) };
}
