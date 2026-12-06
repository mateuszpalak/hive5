import { parseDeviceWorkspace, type AgentRunDetails, type Device, type Id } from '@hive/contracts';
import { compareText } from '@/shell';

/**
 * D80: the Agents section of the sidebar: my active runs grouped by where they run (each of my
 * devices, the server, or still waiting for a device), each with its worktree.
 */

export type SessionGroupKind = 'device' | 'server' | 'waiting';

export interface SessionGroup {
  /** device id, `server` or `waiting` */
  id: string;
  kind: SessionGroupKind;
  device: Device | null;
  /** this app's own device (desktop) */
  local: boolean;
  runs: AgentRunDetails[];
}

/** where the run's worktree is: the folder, whether it is a device's temporary worktree, the repository and the branch */
export interface RunWorktree {
  path: string | null;
  folder: string | null;
  temporary: boolean;
  repo: string | null;
  branch: string | null;
}

const TEMP_WORKTREE = /[\\/]worktrees[\\/][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[\\/]?$/i;

/** the last folder of a path (`/a/b/shop-web/` → `shop-web`, `C:\a\b` → `b`) */
export function folderOf(path: string): string | null {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

/**
 * The worktree of a run. A device run's `cwd` is `device:<id>:<path>` once the device reported its
 * snapshot; a server run's is the server path. Anything else (the "local repository … on the
 * device" description of a device run before its snapshot) is no path.
 */
export function runWorktree(run: Pick<AgentRunDetails, 'cwd' | 'branch' | 'repoName'>): RunWorktree {
  const device = parseDeviceWorkspace(run.cwd);
  const raw = device?.cwd ?? run.cwd ?? null;
  const path = raw && (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) ? raw : null;
  const temporary = path !== null && TEMP_WORKTREE.test(path);
  return { path, folder: path && !temporary ? folderOf(path) : null, temporary, repo: run.repoName ?? null, branch: run.branch ?? null };
}

/** the short worktree text of a row: `shop-web · feat/cart`, the repository when the folder says nothing more */
export function worktreeText(w: RunWorktree, temporaryLabel: string): string | null {
  const place = w.folder ?? (w.temporary ? (w.repo ? `${w.repo} (${temporaryLabel})` : temporaryLabel) : w.repo);
  const parts = [place, w.branch && w.branch !== place ? w.branch : null].filter((p): p is string => Boolean(p));
  return parts.length ? parts.join(' · ') : null;
}

export function deviceIdOfRun(run: Pick<AgentRunDetails, 'runner'>): Id | null {
  return run.runner.startsWith('device:') ? run.runner.slice('device:'.length) : null;
}

/**
 * The groups top to bottom: this computer, my other online devices (and any device a run of mine
 * is on), then the server and the runs still waiting for a device. A device with nothing running
 * stays listed while it is online (sessions of other tools may show up there).
 */
export function sessionGroups(runs: readonly AgentRunDetails[], devices: readonly Device[], opts: { userId: Id; localDeviceId: Id | null }): SessionGroup[] {
  const byDevice = new Map<string, AgentRunDetails[]>();
  const server: AgentRunDetails[] = [];
  const waiting: AgentRunDetails[] = [];
  for (const run of runs) {
    const id = deviceIdOfRun(run);
    if (id) byDevice.set(id, [...(byDevice.get(id) ?? []), run]);
    else if (run.status === 'waiting_for_runner' || run.runner === 'my-device') waiting.push(run);
    else server.push(run);
  }
  const shown = devices.filter((d) => !d.revokedAt && (byDevice.has(d.id) || (d.ownerId === opts.userId && d.online) || d.id === opts.localDeviceId));
  const rank = (d: Device) => (d.id === opts.localDeviceId ? 0 : d.online ? 1 : 2);
  const groups: SessionGroup[] = [...shown]
    .sort((a, b) => rank(a) - rank(b) || compareText(a.name, b.name))
    .map((d) => ({ id: d.id, kind: 'device' as const, device: d, local: d.id === opts.localDeviceId, runs: byDevice.get(d.id) ?? [] }));
  // a run on a device I can no longer see (removed, someone else's): still mine, still shown
  const known = new Set(shown.map((d) => d.id));
  for (const [id, list] of byDevice) if (!known.has(id)) groups.push({ id, kind: 'device', device: null, local: false, runs: list });
  if (server.length) groups.push({ id: 'server', kind: 'server', device: null, local: false, runs: server });
  if (waiting.length) groups.push({ id: 'waiting', kind: 'waiting', device: null, local: false, runs: waiting });
  return groups;
}
