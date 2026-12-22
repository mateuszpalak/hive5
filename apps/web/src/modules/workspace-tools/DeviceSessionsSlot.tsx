import type { DeviceLocalSessions, LocalSession } from '@hive/contracts';
import { useRouterState } from '@tanstack/react-router';
import { SquareTerminal } from 'lucide-react';
import { SidebarDetailLink } from '@/shell';
import { sessionName, STATUS_WORD } from './herdr-live';
import { TOOLS, toolSessionLink, useToolSessions } from './tools';

export function folderOf(path: string | null): string | null {
  const parts = (path ?? '').split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

export function isAgentSession(s: LocalSession): boolean {
  return s.status !== 'done' && (s.agent !== null || s.status === 'working' || s.status === 'blocked');
}

export function deviceSessions(deviceId: string, lists: readonly (readonly DeviceLocalSessions[] | undefined)[]): LocalSession[] {
  const out: LocalSession[] = [];
  for (const list of lists) for (const d of list ?? []) if (d.deviceId === deviceId) out.push(...d.sessions.filter(isAgentSession));
  return out;
}

export function DeviceSessionsSlot({ deviceId }: { deviceId: string }) {
  const herdr = useToolSessions('herdr').data;
  const orca = useToolSessions('orca').data;
  const rex = useToolSessions('rex').data;
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const sessions = deviceSessions(deviceId, [herdr, orca, rex]);
  if (!sessions.length) return null;
  return (
    <>
      {sessions.map((s) => {
        const tool = TOOLS[s.source];
        const to = toolSessionLink(s.source, deviceId, s.id);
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
