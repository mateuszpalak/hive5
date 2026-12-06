import type { DeviceLocalSessions, LocalSession } from '@hive/contracts';
import { useRouterState } from '@tanstack/react-router';
import { SquareTerminal } from 'lucide-react';
import { SidebarDetailLink } from '@/shell';
import { herdrLiveLink, sessionName, STATUS_WORD, useLocalSessions } from './herdr-live';
import { orcaPreviewLink, useOrcaSessions } from './orca';
import { rexLink, useRexSessions } from './rex';

const TOOL: Record<LocalSession['source'], { name: string; link: (deviceId: string, sessionId: string) => string }> = {
  herdr: { name: 'herdr', link: herdrLiveLink },
  orca: { name: 'Orca', link: orcaPreviewLink },
  rex: { name: 'Rex', link: rexLink },
};

/** the last folder of a path: the worktree a session works in (`/r/shop/.worktrees/fix` → `fix`) */
export function folderOf(path: string | null): string | null {
  const parts = (path ?? '').split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

/** an agent's session (a plain shell is not one); a finished session is no longer "working now" */
export function isAgentSession(s: LocalSession): boolean {
  return s.status !== 'done' && (s.agent !== null || s.status === 'working' || s.status === 'blocked');
}

/** the sessions of one device across the tools whose lists the person turned on */
export function deviceSessions(deviceId: string, lists: readonly (readonly DeviceLocalSessions[] | undefined)[]): LocalSession[] {
  const out: LocalSession[] = [];
  for (const list of lists) for (const d of list ?? []) if (d.deviceId === deviceId) out.push(...d.sessions.filter(isAgentSession));
  return out;
}

/**
 * D80: the Orca / Rex / herdr sessions of one device in the Agents sidebar (slot
 * `agents.device.sessions`), each with its tool, state and worktree folder. Only the tools that are
 * on (experimental features, per device opt-in: D12, D46, D54) are asked; nothing renders without
 * sessions.
 */
export function DeviceSessionsSlot({ deviceId }: { deviceId: string }) {
  const herdr = useLocalSessions().data;
  const orca = useOrcaSessions().data;
  const rex = useRexSessions().data;
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const sessions = deviceSessions(deviceId, [herdr, orca, rex]);
  if (!sessions.length) return null;
  return (
    <>
      {sessions.map((s) => {
        const tool = TOOL[s.source];
        const to = tool.link(deviceId, s.id);
        const folder = folderOf(s.cwd);
        const state = s.status === 'working' ? null : STATUS_WORD[s.status];
        return (
          <SidebarDetailLink
            key={`${s.source}:${s.id}`}
            to={to}
            active={decodeURIComponent(pathname) === decodeURIComponent(to)}
            icon={<SquareTerminal />}
            label={sessionName(s)}
            detail={[tool.name, state, folder].filter(Boolean).join(' · ')}
            title={[sessionName(s), tool.name, STATUS_WORD[s.status], s.cwd].filter(Boolean).join('\n')}
          />
        );
      })}
    </>
  );
}
