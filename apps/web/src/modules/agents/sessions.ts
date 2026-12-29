import { isRunTerminal, parseDeviceWorkspace, type AgentRunDetails, type AgentWorkItem, type AgentWorkState, type Device, type Id } from '@hive/contracts';
import { compareText } from '@/shell';

export interface DeviceGroup {
  id: string;
  device: Device | null;
  local: boolean;
  runs: AgentRunDetails[];
}

export interface RunWorktree {
  path: string | null;
  folder: string | null;
  temporary: boolean;
  repo: string | null;
  branch: string | null;
}

const TEMP_WORKTREE = /[\\/]worktrees[\\/][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[\\/]?$/i;

export function folderOf(path: string): string | null {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

export function runWorktree(run: Pick<AgentRunDetails, 'cwd' | 'branch' | 'repoName'>): RunWorktree {
  const device = parseDeviceWorkspace(run.cwd);
  const raw = device?.cwd ?? run.cwd ?? null;
  const path = raw && (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) ? raw : null;
  const temporary = path !== null && TEMP_WORKTREE.test(path);
  return { path, folder: path && !temporary ? folderOf(path) : null, temporary, repo: run.repoName ?? null, branch: run.branch ?? null };
}

export function worktreeText(w: RunWorktree, temporaryLabel: string): string | null {
  const place = w.folder ?? (w.temporary ? (w.repo ? `${w.repo} (${temporaryLabel})` : temporaryLabel) : w.repo);
  const parts = [place, w.branch && w.branch !== place ? w.branch : null].filter((p): p is string => Boolean(p));
  return parts.length ? parts.join(' · ') : null;
}

export function deviceIdOfRun(run: Pick<AgentRunDetails, 'runner'>): Id | null {
  return run.runner.startsWith('device:') ? run.runner.slice('device:'.length) : null;
}

export function deviceGroups(runs: readonly AgentRunDetails[], devices: readonly Device[], opts: { userId: Id; localDeviceId: Id | null }): DeviceGroup[] {
  const byDevice = new Map<string, AgentRunDetails[]>();
  for (const run of runs) {
    const id = deviceIdOfRun(run);
    if (id) byDevice.set(id, [...(byDevice.get(id) ?? []), run]);
  }
  const shown = devices.filter((d) => !d.revokedAt && (byDevice.has(d.id) || (d.ownerId === opts.userId && d.online) || d.id === opts.localDeviceId));
  const rank = (d: Device) => (d.id === opts.localDeviceId ? 0 : d.online ? 1 : 2);
  const groups: DeviceGroup[] = [...shown]
    .sort((a, b) => rank(a) - rank(b) || compareText(a.name, b.name))
    .map((d) => ({ id: d.id, device: d, local: d.id === opts.localDeviceId, runs: byDevice.get(d.id) ?? [] }));
  const known = new Set(shown.map((d) => d.id));
  for (const [id, list] of byDevice) if (!known.has(id)) groups.push({ id, device: null, local: false, runs: list });
  return groups;
}

export type SessionState = AgentWorkState | 'finished';

export interface SessionStateGroup {
  state: SessionState;
  runs: AgentRunDetails[];
}

export type WorkByRun = ReadonlyMap<Id, AgentWorkItem>;

const SESSION_ORDER = ['waiting', 'working', 'stuck', 'finished'] as const satisfies readonly SessionState[];

function sessionState(run: AgentRunDetails, item: AgentWorkItem | undefined): SessionState {
  if (isRunTerminal(run.status)) return 'finished';
  if (run.status === 'blocked') return item?.state === 'stuck' ? 'stuck' : 'waiting';
  return run.status === 'waiting_for_runner' && run.runnerWaitReason !== 'busy' ? 'stuck' : 'working';
}

export function finishedToday(runs: readonly AgentRunDetails[], userId: Id, now: Date = new Date()): AgentRunDetails[] {
  const today = now.toDateString();
  return runs
    .filter((r) => isRunTerminal(r.status) && (r.executorUserId ?? r.actingUserId) === userId && r.finishedAt && new Date(r.finishedAt).toDateString() === today)
    .sort((a, b) => Date.parse(b.finishedAt!) - Date.parse(a.finishedAt!));
}

export function sessionStateGroups(active: readonly AgentRunDetails[], finished: readonly AgentRunDetails[], work: WorkByRun): SessionStateGroup[] {
  const running = new Set(active.map((r) => r.id));
  const runs = [...active, ...finished.filter((r) => !running.has(r.id))];
  return SESSION_ORDER.map((state) => ({ state, runs: runs.filter((r) => sessionState(r, work.get(r.id)) === state) })).filter((g) => g.runs.length > 0);
}
