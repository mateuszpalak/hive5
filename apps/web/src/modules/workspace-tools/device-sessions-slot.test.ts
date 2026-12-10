import { describe, expect, it } from 'vitest';
import type { DeviceLocalSessions, LocalSession } from '@hive/contracts';
import { deviceSessions, folderOf, isAgentSession } from './DeviceSessionsSlot';

const session = (id: string, patch: Partial<LocalSession> = {}): LocalSession => ({
  id,
  source: 'orca',
  workspace: 'local',
  paneId: id,
  workspaceId: 'w',
  tabId: 't',
  agent: 'claude',
  title: null,
  status: 'working',
  cwd: '/r/shop/.worktrees/fix',
  focused: false,
  ...patch,
});
const list = (deviceId: string, sessions: LocalSession[]): DeviceLocalSessions => ({ deviceId, deviceName: 'd', online: true, available: true, error: null, sessions, updatedAt: null });

describe('D80: other tools sessions in the Agents sidebar', () => {
  it('keeps the agent sessions of one device across the tools, without shells and finished ones', () => {
    const orca = [list('d1', [session('a'), session('shell', { agent: null, status: 'idle' }), session('old', { status: 'done' })]), list('d2', [session('b')])];
    const rex = [list('d1', [session('c', { source: 'rex', agent: null, status: 'blocked' })])];
    expect(deviceSessions('d1', [undefined, orca, rex]).map((s) => s.id)).toEqual(['a', 'c']);
    expect(isAgentSession(session('idle', { status: 'idle' }))).toBe(true);
  });

  it('shows the worktree folder of a session', () => {
    expect(folderOf('/r/shop/.worktrees/fix')).toBe('fix');
    expect(folderOf('C:\\work\\api\\')).toBe('api');
    expect(folderOf(null)).toBeNull();
  });
});
