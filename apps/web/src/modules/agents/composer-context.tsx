import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDown, FolderGit2, FolderKanban, Laptop } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { composerOptions, useProjectRepos, useRunnerDeviceList, useServerCapability, useSession, type ComposerToolsSlotProps } from '@/shell';
import { cn, Menu, type MenuItem } from '@/ui';
import { useProviderStatus } from './api';
import { composerMessages } from './composer.messages';
import { accountShownFor, deviceAccounts } from './device-accounts';

const { t } = composerMessages;

/** D83: what I picked for one conversation (device, repository); kept in this browser */
export interface SavedWhere {
  runnerTarget?: string;
  repoId?: Id;
}

const STORAGE_KEY = 'hive5.composer.where.v1';
const listeners = new Set<() => void>();
let cache: Record<string, SavedWhere> | null = null;

function readAll(): Record<string, SavedWhere> {
  if (cache) return cache;
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '{}');
    cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, SavedWhere>) : {};
  } catch {
    cache = {};
  }
  return cache;
}

const EMPTY: SavedWhere = {};

export const savedWhere = {
  get(userId: Id, channelId: Id): SavedWhere {
    return readAll()[`${userId}:${channelId}`] ?? EMPTY;
  },
  set(userId: Id, channelId: Id, patch: SavedWhere): void {
    const key = `${userId}:${channelId}`;
    const merged = { ...savedWhere.get(userId, channelId), ...patch };
    const next: SavedWhere = { ...(merged.runnerTarget ? { runnerTarget: merged.runnerTarget } : {}), ...(merged.repoId ? { repoId: merged.repoId } : {}) };
    const all = { ...readAll() };
    if (next.runnerTarget || next.repoId) all[key] = next;
    else delete all[key];
    cache = all;
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
      // private mode / full storage: the choice lasts until the page reloads
    }
    for (const l of listeners) l();
  },
  /** tests */
  reset(): void {
    cache = null;
  },
};

function useSavedWhere(userId: Id, channelId: Id): SavedWhere {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => savedWhere.get(userId, channelId),
    () => EMPTY,
  );
}

const TRIGGER =
  'inline-flex h-control-sm max-w-48 min-w-0 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:h-control-md [&_svg]:size-3.5 [&_svg]:shrink-0';

/**
 * Slot `chat.composer.context` (D83): where the agents I call here work, above the field like a chat app
 * Build ("hive · main · This Mac"): the conversation's project, a repository of it ("Automatic" =
 * the usual routing, D36) and one of my devices ("Preferred device" = Settings → Devices, D65).
 * Only my own devices are offered (I pay, D60 c1); the server checks both again. The choice is
 * kept per conversation in this browser and goes with each message I send here.
 */
export function ComposerContextRow({ channelId, composerKey, projectId: channelProjectId, canWrite, archived }: ComposerToolsSlotProps) {
  const { user, project: current, projects } = useSession();
  const projectId = channelProjectId ?? current?.id ?? null;
  const project = projects.find((p) => p.id === projectId) ?? null;
  const reposSupported = useServerCapability('task-repos') === true;
  const { repos } = useProjectRepos(reposSupported ? projectId : null);
  const own = (useRunnerDeviceList().data ?? []).filter((d) => !d.revokedAt && d.ownerId === user.id);
  const saved = useSavedWhere(user.id, channelId);
  // a device or repository that is gone (revoked, removed from the project) falls back to automatic
  const runnerTarget = saved.runnerTarget && own.some((d) => `device:${d.id}` === saved.runnerTarget) ? saved.runnerTarget : undefined;
  const repoId = saved.repoId && repos.some((r) => r.id === saved.repoId) ? saved.repoId : undefined;

  useEffect(() => {
    composerOptions.set(composerKey, { runnerTarget, repoId });
    return () => composerOptions.set(composerKey, { runnerTarget: undefined, repoId: undefined });
  }, [composerKey, runnerTarget, repoId]);

  if (!canWrite || archived) return null;
  return (
    <WhereRow
      project={project}
      repos={repos}
      repoId={repoId}
      onRepo={(id) => savedWhere.set(user.id, channelId, { repoId: id })}
      devices={own}
      runnerTarget={runnerTarget}
      onDevice={(target) => savedWhere.set(user.id, channelId, { runnerTarget: target })}
    />
  );
}

/**
 * D83, D84: the row of where agents work, shared by the chat composer and the agent page's start
 * field: the project (read only), a repository ("Automatic" = routing) and one of my own devices
 * ("Preferred device" = Settings → Devices). Quiet 12 px buttons, each opening a menu.
 */
export function WhereRow({
  project,
  repos,
  repoId,
  onRepo,
  devices,
  runnerTarget,
  onDevice,
  server = null,
}: {
  project: { name: string } | null;
  repos: readonly { id: Id; name: string; primary?: boolean }[];
  repoId: Id | undefined;
  onRepo: (repoId: Id | undefined) => void;
  /** my own devices only (I pay, D60 c1) */
  devices: readonly { id: Id; name: string; online: boolean }[];
  runnerTarget: string | undefined;
  onDevice: (runnerTarget: string | undefined) => void;
  /** the transitional server mode (D60 h2): "Hive5 server" is offered too (the agent page only) */
  server?: { label: string } | null;
}) {
  const device = devices.find((d) => `device:${d.id}` === runnerTarget);
  const repo = repos.find((r) => r.id === repoId);
  // PLQ-620 (D85): with more than one Claude account on my devices, say which one a device pays from
  const claude = useProviderStatus('claude', devices.length > 0);
  const accounts = deviceAccounts(claude.data?.devices ?? []);
  const accountOf = (id: Id | undefined) => accountShownFor(accounts, id);
  const account = accountOf(device?.id);
  const parts: ReactNode[] = [];
  if (project)
    parts.push(
      <span key="project" className={cn(TRIGGER, 'hover:bg-transparent hover:text-muted')} title={t('projectTitle', { name: project.name })} data-testid="context-project">
        <FolderKanban aria-hidden />
        <span className="truncate">{project.name}</span>
      </span>,
    );
  if (repos.length > 0) {
    const items: MenuItem[] = [
      { label: t('repoAuto'), hint: t('repoAutoHint'), onSelect: () => onRepo(undefined) },
      { type: 'separator' },
      ...repos.map((r) => ({ label: r.name, ...(r.primary ? { hint: t('repoPrimary') } : {}), onSelect: () => onRepo(r.id) })),
    ];
    parts.push(
      <Menu
        key="repo"
        items={items}
        trigger={(p) => (
          <button type="button" {...p} className={TRIGGER} title={t('repoTitle')} data-testid="context-repo">
            <FolderGit2 aria-hidden />
            <span className="truncate">{repo ? repo.name : t('repoAuto')}</span>
            <ChevronDown aria-hidden />
          </button>
        )}
      />,
    );
  }
  if (devices.length > 0 || server) {
    const items: MenuItem[] = [
      { label: t('devicePreferred'), hint: t('devicePreferredHint'), onSelect: () => onDevice(undefined) },
      { type: 'separator' },
      ...(server ? [{ label: server.label, onSelect: () => onDevice('server') }] : []),
      ...devices.map((d) => ({ label: d.name, hint: [accountOf(d.id), d.online ? t('online') : t('offline')].filter(Boolean).join(' · '), onSelect: () => onDevice(`device:${d.id}`) })),
    ];
    parts.push(
      <Menu
        key="device"
        items={items}
        trigger={(p) => (
          <button
            type="button"
            {...p}
            className={cn(TRIGGER, account && 'max-w-80')}
            title={device && account ? t('deviceAccountTitle', { device: device.name, email: account }) : t('deviceTitle')}
            data-testid="context-device"
          >
            <Laptop aria-hidden />
            <span className="truncate">{device ? device.name : runnerTarget === 'server' && server ? server.label : t('devicePreferred')}</span>
            {account && (
              <span className="min-w-0 truncate text-subtle" data-testid="context-device-account">
                {account}
              </span>
            )}
            {device && !device.online && <span className="text-subtle">{t('offline')}</span>}
            <ChevronDown aria-hidden />
          </button>
        )}
      />,
    );
  }
  if (!parts.length) return null;
  return <>{parts}</>;
}
