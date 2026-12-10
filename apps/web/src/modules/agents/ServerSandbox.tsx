import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { agentRunSandbox, agentsRuntimeResponseSchema, type AgentRunSandbox, type AgentsRuntimeResponse } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { Badge, Button } from '@/ui';
import { serverSandboxMessages } from './server-sandbox.messages';

function useAgentsRuntime(): AgentsRuntimeResponse | null | undefined {
  const q = useQuery({
    queryKey: ['agents', 'runtime'],
    queryFn: async (): Promise<AgentsRuntimeResponse | null> => {
      try {
        return await api.get('/api/agents/runtime', agentsRuntimeResponseSchema);
      } catch {
        return null;
      }
    },
    staleTime: 60_000,
  });
  return q.data;
}

export function useServerAgents(): boolean {
  const res = useAgentsRuntime();
  if (!res) return false;
  return res.serverAgents ?? res.server !== 'off';
}

export function useServerSandbox(): AgentRunSandbox | undefined {
  const res = useAgentsRuntime();
  if (!res || res.serverAgents === false || res.server === 'off') return undefined;
  return agentRunSandbox(res.sandbox) ?? 'none';
}

export function NoSandboxBadge({ className, device }: { className?: string; device?: boolean }) {
  const { t } = serverSandboxMessages;
  const hint = device ? t('sandbox.deviceHint') : t('sandbox.serverHint');
  return (
    <Badge tone="warning" className={className} title={hint}>
      {t('sandbox.none')}
      <span className="sr-only">: {hint}</span>
    </Badge>
  );
}

const SANDBOX_NAME: Record<Exclude<AgentRunSandbox, 'none'>, string> = { bwrap: 'bubblewrap', seatbelt: 'Seatbelt' };

export function SandboxBadge({ kind, className }: { kind: Exclude<AgentRunSandbox, 'none'>; className?: string }) {
  const { t } = serverSandboxMessages;
  return (
    <Badge className={className} title={t('sandbox.onHint')}>
      {t('sandbox.on', { kind: SANDBOX_NAME[kind] })}
      <span className="sr-only">: {t('sandbox.onHint')}</span>
    </Badge>
  );
}

export function ServerSandboxWarning({ target, className }: { target: string | null | undefined; className?: string }) {
  const sandbox = useServerSandbox();
  if (target !== 'server' || sandbox !== 'none') return null;
  return (
    <p className={className ?? 'flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted'} data-testid="server-sandbox-warning">
      <Badge tone="warning">{serverSandboxMessages.t('sandbox.none')}</Badge>
      <span>{serverSandboxMessages.t('sandbox.serverHint')}</span>
    </p>
  );
}

const SERVER_MODE_HIDDEN_KEY = 'hive.serverModeBanner.hidden';

export function ServerModeBanner() {
  const { hasRole } = useSession();
  const admin = hasRole('admin');
  const res = useAgentsRuntime();
  const [hidden, setHidden] = useState(() => {
    try {
      return sessionStorage.getItem(SERVER_MODE_HIDDEN_KEY) === '1';
    } catch {
      return false;
    }
  });
  if (!admin || hidden || res?.serverAgents !== true) return null;
  const { t } = serverSandboxMessages;
  const hide = () => {
    setHidden(true);
    try {
      sessionStorage.setItem(SERVER_MODE_HIDDEN_KEY, '1');
    } catch {}
  };
  return (
    <div role="status" data-testid="server-mode-banner" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface px-4 py-2.5 text-sm">
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2.5">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0">
          <p className="font-medium text-balance text-fg">{t('serverMode.title')}</p>
          <p className="max-w-[75ch] text-pretty text-muted">{t('serverMode.body')}</p>
        </div>
      </div>
      <Button size="sm" variant="outline" onClick={hide}>
        {t('serverMode.hide')}
      </Button>
    </div>
  );
}
