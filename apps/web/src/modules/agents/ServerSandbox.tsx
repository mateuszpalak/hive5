import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { agentRunSandbox, type AgentRunSandbox, type AgentsRuntimeResponse } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { Badge, Button } from '@/ui';
import { serverSandboxMessages } from './server-sandbox.messages';

/**
 * PLQ-635: the server runtime and sandbox state of the agents module. `useServerAgents` and
 * `ServerSandboxWarning` are provided to the shell and other modules (`WebModule.provides`, the
 * same names from '@/shell'); `ServerModeBanner` fills the `shell.banner` slot.
 */

/**
 * GET /api/agents/runtime, shared by the hooks below (one request). null = the agents module is
 * not installed; undefined while loading.
 */
function useAgentsRuntime(): AgentsRuntimeResponse | null | undefined {
  const q = useQuery({
    queryKey: ['agents', 'runtime'],
    queryFn: async (): Promise<AgentsRuntimeResponse | null> => {
      try {
        return await api.get<AgentsRuntimeResponse>('/api/agents/runtime');
      } catch {
        return null; // agents module not installed
      }
    },
    staleTime: 60_000,
  });
  return q.data;
}

/**
 * D60 (h2): the transitional server mode is on, i.e. agents may still run on the Hive5 server
 * (`HIVE_LEGACY_SERVER_RUNTIME=1`). A server before PLQ-573 does not say: on. Loading or no agents
 * module: off (nothing offers the server).
 */
export function useServerAgents(): boolean {
  const res = useAgentsRuntime();
  if (!res) return false;
  return res.serverAgents ?? res.server !== 'off';
}

/**
 * PLQ-556 (D53): the production server coordinates runners; agents that run on the server itself
 * get no OS sandbox. `undefined` while loading, when the agents module is missing or (PLQ-575) when
 * the server runs no agents at all (no warning), `none` / `bwrap` otherwise. A server before
 * PLQ-556 does not report it: treated as `none`.
 */
export function useServerSandbox(): AgentRunSandbox | undefined {
  const res = useAgentsRuntime();
  if (!res || res.serverAgents === false || res.server === 'off') return undefined;
  return agentRunSandbox(res.sandbox) ?? 'none';
}

/** The "No sandbox" chip with its explanation (title + screen readers); `device` = a device run (PLQ-554). */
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

/** PLQ-554: a run that got an OS sandbox (`bwrap` / `seatbelt`): a neutral chip naming it, with the explanation. */
export function SandboxBadge({ kind, className }: { kind: Exclude<AgentRunSandbox, 'none'>; className?: string }) {
  const { t } = serverSandboxMessages;
  return (
    <Badge className={className} title={t('sandbox.onHint')}>
      {t('sandbox.on', { kind: SANDBOX_NAME[kind] })}
      <span className="sr-only">: {t('sandbox.onHint')}</span>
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
      <Badge tone="warning">{serverSandboxMessages.t('sandbox.none')}</Badge>
      <span>{serverSandboxMessages.t('sandbox.serverHint')}</span>
    </p>
  );
}

const SERVER_MODE_HIDDEN_KEY = 'hive.serverModeBanner.hidden';

/**
 * PLQ-575 (D60 h2): admins see a strip above the content while the transitional server mode is on
 * (agents may run on the server without a sandbox; the mode is removed one release later). Hidden
 * for the rest of the browser session with "Hide"; it comes back in the next one.
 */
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
  // only a server that says so (PLQ-573+): an older one has no transitional mode to warn about
  if (!admin || hidden || res?.serverAgents !== true) return null;
  const { t } = serverSandboxMessages;
  const hide = () => {
    setHidden(true);
    try {
      sessionStorage.setItem(SERVER_MODE_HIDDEN_KEY, '1');
    } catch {
      // private mode: hidden until the next reload
    }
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
