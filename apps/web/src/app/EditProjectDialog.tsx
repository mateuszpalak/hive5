import { projectResponseSchema, errorMessage } from '@hive/contracts';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore } from 'lucide-react';
import type { Project, UpdateProjectBody } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { Button, ConfirmDialog, Dialog, Field, Input, Textarea, toast } from '@/ui';
import { ModuleSlot } from '@/lib/slots';
import { ProjectReposSection } from './ProjectRepos';
import { useSession } from './session';
import { projectMessages } from './project.messages';

interface Draft {
  name: string;
  description: string;
  linearTeamId: string;
  linearProjectId: string;
  sentryProject: string;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function draftOf(project: Project): Draft {
  const s = project.settings ?? {};
  return {
    name: project.name,
    description: project.description,
    linearTeamId: text(s.linearTeamId),
    linearProjectId: text(s.linearProjectId),
    sentryProject: text(s.sentryProject),
  };
}

export function projectPatch(project: Project, d: Draft): UpdateProjectBody {
  const before = draftOf(project);
  const body: UpdateProjectBody = {};
  if (d.name.trim() !== before.name) body.name = d.name.trim();
  if (d.description !== before.description) body.description = d.description;
  const settings: Record<string, string> = {};
  for (const key of ['linearTeamId', 'linearProjectId', 'sentryProject'] as const) {
    if (d[key].trim() !== before[key]) settings[key] = d[key].trim();
  }
  if (Object.keys(settings).length) body.settings = settings;
  return body;
}

export function EditProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { org } = useSession();
  const { t } = projectMessages.useT();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  useEffect(() => setDraft(project ? draftOf(project) : null), [project]);

  const save = useMutation({
    mutationFn: (body: UpdateProjectBody) => api.patch(`/api/projects/${project!.id}`, body, projectResponseSchema),
    onSuccess: ({ project: p }, body) => {
      void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      toast.success(body.archived === true ? t('edit.archived', { name: p.name }) : body.archived === false ? t('edit.restored', { name: p.name }) : t('edit.saved'));
      setConfirmArchive(false);
      onClose();
    },
    onError: (err) => toast.error(t('edit.failed'), { description: errorMessage(err) }),
  });

  if (!project || !draft) return null;
  const set = (key: keyof Draft) => (e: { target: { value: string } }) => setDraft({ ...draft, [key]: e.target.value });
  const patch = projectPatch(project, draft);
  const archived = project.archivedAt !== null;

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        title={t('edit.title', { name: project.name })}
        description={t('edit.descriptionRepos')}
        footer={
          <>
            <Button
              variant="ghost"
              className="mr-auto"
              icon={archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
              onClick={() => (archived ? save.mutate({ archived: false }) : setConfirmArchive(true))}
            >
              {archived ? t('edit.restore') : t('edit.archive')}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button variant="primary" loading={save.isPending} disabled={!draft.name.trim() || Object.keys(patch).length === 0} onClick={() => save.mutate(patch)}>
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label={t('name')}>{(p) => <Input {...p} value={draft.name} onChange={set('name')} />}</Field>
          <Field label={t('description')}>{(p) => <Textarea {...p} value={draft.description} onChange={set('description')} rows={3} />}</Field>
          <ProjectReposSection project={project} />
          <div className="grid gap-4 sm:grid-cols-2">
            {text(project.settings?.linearTeamId) !== '' && (
              <Field label={t('edit.linearTeam')} help={t('edit.linearTeamHelp')}>
                {(p) => <Input {...p} value={draft.linearTeamId} onChange={set('linearTeamId')} autoComplete="off" />}
              </Field>
            )}
            <Field label={t('edit.linearProject')}>{(p) => <Input {...p} value={draft.linearProjectId} onChange={set('linearProjectId')} autoComplete="off" />}</Field>
            <Field label={t('edit.sentryProject')} help={t('edit.sentryHelpRepos')}>
              {(p) => <Input {...p} value={draft.sentryProject} onChange={set('sentryProject')} placeholder="backend" autoComplete="off" />}
            </Field>
          </div>
          <p className="text-xs text-muted">{t('edit.linearBoardsNote')}</p>
          <p className="text-xs text-muted">{t('edit.githubTokenNote')}</p>
          <ModuleSlot name="project.settings" props={{ projectId: project.id, projectName: project.name }} />
        </div>
      </Dialog>
      <ConfirmDialog
        open={confirmArchive}
        onClose={() => setConfirmArchive(false)}
        onConfirm={() => save.mutate({ archived: true })}
        loading={save.isPending}
        danger
        title={t('edit.archiveConfirm', { name: project.name })}
        description={t('edit.archiveBody')}
        confirmLabel={t('edit.archive')}
      />
    </>
  );
}
