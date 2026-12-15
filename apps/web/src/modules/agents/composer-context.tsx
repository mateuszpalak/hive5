import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDown, FolderGit2, Laptop } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { composerOptions, useProjectRepos, useRunnerDeviceList, useServerCapability, useSession, type ComposerToolsSlotProps } from '@/shell';
import { cn, Menu, type MenuItem } from '@/ui';
import { useProviderStatus } from './api';
import { composerMessages } from './composer.messages';
import { accountShownFor, deviceAccounts } from './device-accounts';

const { t } = composerMessages;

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
    } catch {}
    for (const l of listeners) l();
  },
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

export const COMPOSER_CHIP =
  'inline-flex h-control-sm max-w-40 min-w-0 shrink-0 items-center gap-1 rounded-[5px] border border-line px-[7px] text-small text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:h-control-md [&_svg]:size-3.5 [&_svg]:shrink-0';

export function ComposerWhere({ channelId, composerKey, projectId: channelProjectId, canWrite, archived, continuedSession }: ComposerToolsSlotProps) {
  const { user, project: current } = useSession();
  const projectId = channelProjectId ?? current?.id ?? null;
  const reposSupported = useServerCapability('task-repos') === true;
  const { repos } = useProjectRepos(reposSupported ? projectId : null);
  const own = (useRunnerDeviceList().data ?? []).filter((d) => !d.revokedAt && d.ownerId === user.id);
  const saved = useSavedWhere(user.id, channelId);
  const active = canWrite && !archived && !continuedSession;
  const runnerTarget = active && saved.runnerTarget && own.some((d) => `device:${d.id}` === saved.runnerTarget) ? saved.runnerTarget : undefined;
  const repoId = active && saved.repoId && repos.some((r) => r.id === saved.repoId) ? saved.repoId : undefined;

  useEffect(() => {
    composerOptions.set(composerKey, { runnerTarget, repoId });
    return () => composerOptions.set(composerKey, { runnerTarget: undefined, repoId: undefined });
  }, [composerKey, runnerTarget, repoId]);

  if (!active) return null;
  return (
    <WhereChips
      repos={repos}
      repoId={repoId}
      onRepo={(id) => savedWhere.set(user.id, channelId, { repoId: id })}
      devices={own}
      runnerTarget={runnerTarget}
      onDevice={(target) => savedWhere.set(user.id, channelId, { runnerTarget: target })}
    />
  );
}

export function WhereChips({
  repos,
  repoId,
  onRepo,
  devices,
  runnerTarget,
  onDevice,
  server = null,
  labelled = false,
}: {
  repos: readonly { id: Id; name: string; primary?: boolean }[];
  repoId: Id | undefined;
  onRepo: (repoId: Id | undefined) => void;
  devices: readonly { id: Id; name: string; online: boolean }[];
  runnerTarget: string | undefined;
  onDevice: (runnerTarget: string | undefined) => void;
  server?: { label: string } | null;
  labelled?: boolean;
}) {
  const device = devices.find((d) => `device:${d.id}` === runnerTarget);
  const repo = repos.find((r) => r.id === repoId);
  const claude = useProviderStatus('claude', devices.length > 0);
  const accounts = deviceAccounts(claude.data?.devices ?? []);
  const accountOf = (id: Id | undefined) => accountShownFor(accounts, id);
  const account = accountOf(device?.id);
  const parts: ReactNode[] = [];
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
          <button type="button" {...p} className={COMPOSER_CHIP} title={t('repoTitle')} data-testid="context-repo">
            <FolderGit2 aria-hidden />
            <span className="truncate">{repo ? repo.name : t('repoAuto')}</span>
            <ChevronDown aria-hidden />
          </button>
        )}
      />,
    );
  }
  if (devices.length > 0 || server || labelled) {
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
            className={cn(COMPOSER_CHIP, account && 'sm:max-w-72', labelled && 'max-w-56')}
            title={device && account ? t('deviceAccountTitle', { device: device.name, email: account }) : t('deviceTitle')}
            data-testid="context-device"
          >
            <Laptop aria-hidden />
            {labelled && <span className="shrink-0 text-subtle">{t('runsOn')}</span>}
            <span className="truncate">{device ? device.name : runnerTarget === 'server' && server ? server.label : t('devicePreferred')}</span>
            {account && (
              <span className="hidden min-w-0 truncate text-subtle sm:inline" data-testid="context-device-account">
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
