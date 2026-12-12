import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FolderOpen } from 'lucide-react';
import { platform } from '@/shell';
import { Badge, Button, Input, Spinner, toast } from '@/ui';
import { runnerKeys, useDeviceRepos, useLocalCore, useProjects } from './api';
import { canClone, CloneControls, useRepoClones } from './CloneRepo';
import { runnersMessages } from './messages';
import { devicePathGroups, pathPatch, type DeviceMapping, type DevicePathRow } from './repo-paths';

const { t } = runnersMessages;

export function ProjectPaths({ mapping, enabled }: { mapping: DeviceMapping; enabled: boolean }) {
  const list = useProjects();
  const repos = useDeviceRepos();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const groups = devicePathGroups(list.data ?? [], repos.repos, mapping);
  const perRepo = groups.some((g) => g.rows.some((r) => r.kind === 'repo'));
  const cloning = canClone(useLocalCore().data?.info);
  const saveClone = async (repoId: string, path: string) => {
    await platform.core.checkRepoPath(path);
    await platform.core.configureRunner({ server: platform.serverUrl(), repos: { [repoId]: path }, enable: enabled });
    await qc.invalidateQueries({ queryKey: runnerKeys.localRunner });
  };
  const clones = useRepoClones(saveClone);

  const save = async (row: DevicePathRow, path: string | null) => {
    setSaving(row.key);
    try {
      if (path) await platform.core.checkRepoPath(path);
      await platform.core.configureRunner({ server: platform.serverUrl(), ...pathPatch(row, path), enable: enabled });
      setDraft(({ [row.key]: _drop, ...rest }) => rest);
      toast.success(path ? t('paths.saved') : t('paths.removed'));
      void qc.invalidateQueries({ queryKey: runnerKeys.localRunner });
    } catch (err) {
      toast.error(t('saveFailed'), { description: (err as Error).message });
    } finally {
      setSaving(null);
    }
  };

  const pathRow = (row: DevicePathRow, nested: boolean) => {
    const v = draft[row.key] ?? row.path;
    const dirty = draft[row.key] !== undefined && draft[row.key] !== row.path;
    const what = row.kind === 'repo' ? t('paths.whatRepo', { label: row.label }) : t('paths.whatProject', { label: row.label });
    return (
      <div key={row.key} className={nested ? 'flex flex-wrap items-center gap-2 py-1' : 'flex flex-wrap items-center gap-2'}>
        <div className="w-40 min-w-0 shrink-0">
          <p className="flex min-w-0 items-center gap-1 text-sm font-medium">
            <span className="truncate">{row.label}</span>
            {row.primary && <Badge tone="neutral">{t('paths.primary')}</Badge>}
          </p>
          {row.detail && <p className="truncate text-xs text-muted">{row.detail}</p>}
        </div>
        <Input
          className="min-w-48 flex-1 font-mono text-xs"
          value={v}
          placeholder={row.fallback ?? t('paths.placeholder')}
          aria-label={t('paths.pathOf', { what })}
          onChange={(e) => setDraft((d) => ({ ...d, [row.key]: e.target.value }))}
        />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('paths.pickFolder')}
          onClick={() =>
            void platform.core
              .pickFolder(row.kind === 'repo' ? t('paths.pickRepo', { label: row.label }) : t('paths.pickProject', { label: row.label }))
              .then((dir) => dir && setDraft((d) => ({ ...d, [row.key]: dir })))
              .catch((err: Error) => toast.error(t('paths.pickFailed'), { description: err.message }))
          }
        >
          <FolderOpen className="size-4" />
        </Button>
        {dirty ? (
          <Button size="sm" variant="primary" loading={saving === row.key} onClick={() => void save(row, v.trim() || null)}>
            {t('save')}
          </Button>
        ) : row.path ? (
          <Button size="sm" variant="ghost" loading={saving === row.key} onClick={() => void save(row, null)}>
            {t('delete')}
          </Button>
        ) : null}
        {row.fallback && !dirty && <p className="w-full text-xs text-muted">{t('paths.fallback', { path: row.fallback })}</p>}
        {cloning && row.clone && (!row.path || clones.states[row.clone.repoId]) && (
          <CloneControls
            target={row.clone}
            label={row.label}
            state={clones.states[row.clone.repoId]}
            onStart={clones.start}
            onCancel={clones.cancel}
            onDismiss={clones.dismiss}
          />
        )}
      </div>
    );
  };

  return (
    <div>
      <p className="text-sm font-medium">{perRepo ? t('paths.titleRepos') : t('paths.titleProjects')}</p>
      <p className="mb-2 text-xs text-muted">{perRepo ? t('paths.hintRepos') : t('paths.hintProjects')}</p>
      {list.isLoading || repos.isLoading ? (
        <Spinner />
      ) : groups.length === 0 ? (
        <p className="text-sm text-muted">{t('paths.noProjects')}</p>
      ) : (
        <ul className="divide-y divide-border-faint rounded-lg border border-border-faint bg-surface">
          {groups.map((g) =>
            g.rows.length === 1 && g.rows[0]!.kind === 'project' ? (
              <li key={g.project.id} className="px-3 py-2">
                {pathRow(g.rows[0]!, false)}
              </li>
            ) : (
              <li key={g.project.id} className="px-3 py-2">
                <p className="mb-1 text-xs font-medium text-muted">{g.project.name}</p>
                {g.rows.map((row) => pathRow(row, true))}
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}
