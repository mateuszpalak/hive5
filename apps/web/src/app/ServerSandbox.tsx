import { useQuery } from '@tanstack/react-query';
import type { AgentRunSandbox, AgentsRuntimeResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { Badge } from '@/ui';
import { shellMessages } from './messages';

/**
 * PLQ-556 (D53): the production server coordinates runners; agents that run on the server itself
 * get no OS sandbox. `undefined` while loading or when the agents module is missing (no warning),
 * `none` / `bwrap` otherwise. A server before PLQ-556 does not report it: treated as `none`.
 */
export function useServerSandbox(): AgentRunSandbox | undefined {
  const q = useQuery({
    queryKey: ['agents', 'runtime'],
    queryFn: async (): Promise<AgentRunSandbox | null> => {
      try {
        const res = await api.get<AgentsRuntimeResponse>('/api/agents/runtime');
        return res.sandbox === 'bwrap' ? 'bwrap' : 'none';
      } catch {
        return null; // agents module not installed
      }
    },
    staleTime: 60_000,
  });
  return q.data ?? undefined;
}

/** The "No sandbox" chip with its explanation (title + screen readers). */
export function NoSandboxBadge({ className }: { className?: string }) {
  const { t } = shellMessages;
  return (
    <Badge tone="warning" className={className} title={t('sandbox.serverHint')}>
      {t('sandbox.none')}
      <span className="sr-only">: {t('sandbox.serverHint')}</span>
    </Badge>
  );
}

/**
 * Shown where a run's runner is chosen: a warning chip and one line of explanation when the
 * chosen runner is the server and the server runs agents without a sandbox. `target` is the
 * effective runner (`server` | `my-device` | `device:<id>`); null / undefined = unknown (nothing).
 */
export function ServerSandboxWarning({ target, className }: { target: string | null | undefined; className?: string }) {
  const sandbox = useServerSandbox();
  if (target !== 'server' || sandbox !== 'none') return null;
  return (
    <p className={className ?? 'flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted'} data-testid="server-sandbox-warning">
      <Badge tone="warning">{shellMessages.t('sandbox.none')}</Badge>
      <span>{shellMessages.t('sandbox.serverHint')}</span>
    </p>
  );
}
