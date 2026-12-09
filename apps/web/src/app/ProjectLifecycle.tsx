import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import type { Project, ProjectsResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/i18n';
import { coreKeys } from '@/lib/query';
import { useServerCapability } from '@/lib/server-contract';
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, ListGroup, ListRow, ListSection, toast } from '@/ui';
import { useSession } from './session';
import { projectMessages } from './project.messages';
import { settingsMessages } from './settings.messages';

/** PLQ-631 (D89): the typed confirmation matches the project's name exactly (surrounding spaces aside) */
export function deleteConfirmed(project: Pick<Project, 'name'>, typed: string): boolean {
  return typed.trim() === project.name.trim();
}

/** archive (true) or restore (false) a project; admins only (the server checks) */
export function useSetProjectArchived(onDone?: () => void) {
  const { org } = useSession();
  const { t } = projectMessages.useT();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ project, archived }: { project: Project; archived: boolean }) => api.patch<{ project: Project }>(`/api/projects/${project.id}`, { archived }),
    onSuccess: ({ project }, { archived }) => {
      void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      if (archived) toast.success(t('edit.archived', { name: project.name }), { description: t('archive.whereRestore') });
      else toast.success(t('edit.restored', { name: project.name }));
      onDone?.();
    },
    onError: (err) => toast.error(t('edit.failed'), { description: (err as Error).message }),
  });
}

/** PLQ-631 (D89): "Archive project" with a confirmation (the project picker's menu, the edit dialog) */
export function ArchiveProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { t } = projectMessages.useT();
  const archive = useSetProjectArchived(onClose);
  return (
    <ConfirmDialog
      open={project !== null}
      onClose={onClose}
      onConfirm={() => project && archive.mutate({ project, archived: true })}
      loading={archive.isPending}
      danger
      title={t('edit.archiveConfirm', { name: project?.name ?? '' })}
      description={t('edit.archiveBody')}
      confirmLabel={t('edit.archive')}
    />
  );
}

/**
 * PLQ-631 (D89): delete an archived project for good. The person types the project's name; the
 * dialog says what goes and what stays.
 */
export function DeleteProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { org } = useSession();
  const { t } = projectMessages.useT();
  const qc = useQueryClient();
  const [typed, setTyped] = useState('');
  useEffect(() => setTyped(''), [project?.id]);
  const remove = useMutation({
    mutationFn: (p: Project) => api.delete(`/api/projects/${p.id}`),
    onSuccess: (_res, p) => {
      void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      toast.success(t('delete.done', { name: p.name }));
      onClose();
    },
    onError: (err) => toast.error(t('delete.failed'), { description: (err as Error).message }),
  });
  if (!project) return null;
  const confirmed = deleteConfirmed(project, typed);
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={t('delete.title', { name: project.name })}
      description={t('delete.body')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="danger" loading={remove.isPending} disabled={!confirmed} onClick={() => remove.mutate(project)}>
            {t('delete.submit')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (confirmed && !remove.isPending) remove.mutate(project);
        }}
      >
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li>{t('delete.goes')}</li>
          <li>{t('delete.stays')}</li>
          <li>{t('delete.usage')}</li>
        </ul>
        <Field label={t('delete.typeName', { name: project.name })}>
          {(p) => <Input {...p} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} data-autofocus />}
        </Field>
      </form>
    </Dialog>
  );
}

/**
 * PLQ-631 (D89): Settings → Projects → Archived (admins): every archived project with "Restore"
 * and, on a server that can, "Delete" (typed confirmation). Hidden while there are none.
 */
export function ArchivedProjects({ orgId }: { orgId: string }) {
  const { t } = settingsMessages.useT();
  const canDelete = useServerCapability('project-delete') !== false;
  const [deleting, setDeleting] = useState<Project | null>(null);
  const all = useQuery({
    queryKey: [...coreKeys.projects(orgId), 'with-archived'],
    queryFn: () => api.get<ProjectsResponse>('/api/projects?archived=1'),
  });
  const restore = useSetProjectArchived();
  const archived = (all.data?.projects ?? []).filter((p) => p.archivedAt !== null);
  if (archived.length === 0) return null;
  return (
    <ListSection title={t('projects.archivedTitle')} description={t('projects.archivedDescription')}>
      <ListGroup>
        {archived.map((p) => (
          <ListRow
            key={p.id}
            leading={<Archive className="text-muted" aria-hidden />}
            title={p.name}
            titleExtra={<Badge>{t('projects.archived')}</Badge>}
            description={t('projects.archivedOn', { date: formatDate(p.archivedAt!) })}
            actionsVisible
            actions={
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<ArchiveRestore className="size-4" />}
                  loading={restore.isPending && restore.variables?.project.id === p.id}
                  onClick={() => restore.mutate({ project: p, archived: false })}
                >
                  {t('projects.restore')}
                </Button>
                {canDelete && (
                  <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setDeleting(p)}>
                    {t('projects.delete')}
                  </Button>
                )}
              </>
            }
          />
        ))}
      </ListGroup>
      <DeleteProjectDialog project={deleting} onClose={() => setDeleting(null)} />
    </ListSection>
  );
}
