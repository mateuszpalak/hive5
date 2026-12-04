import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore } from 'lucide-react';
import type { Project, UpdateProjectBody } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { Button, ConfirmDialog, Dialog, Field, Input, Textarea, toast } from '@/ui';
import { ModuleSlot } from '@/lib/slots';
import { useServerCapability } from '@/lib/server-contract';
import { ProjectReposSection } from './ProjectRepos';
import { useSession } from './session';
import { projectMessages } from './project.messages';

const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/;

interface Draft {
  name: string;
  description: string;
  githubRepo: string;
  defaultBranch: string;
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
    githubRepo: text(s.githubRepo),
    defaultBranch: text(s.defaultBranch),
    linearTeamId: text(s.linearTeamId),
    linearProjectId: text(s.linearProjectId),
    sentryProject: text(s.sentryProject),
  };
}

/**
 * PATCH body with only the changed fields ("" clears a setting). With project repositories
 * (PLQ-451) the repository and its branch are edited in "Repositories", so `legacyRepo` is false and
 * those keys are never sent.
 */
export function projectPatch(project: Project, d: Draft, legacyRepo = true): UpdateProjectBody {
  const before = draftOf(project);
  const body: UpdateProjectBody = {};
  if (d.name.trim() !== before.name) body.name = d.name.trim();
  if (d.description !== before.description) body.description = d.description;
  const settings: Record<string, string> = {};
  const keys = legacyRepo ? (['githubRepo', 'defaultBranch', 'linearTeamId', 'linearProjectId', 'sentryProject'] as const) : (['linearTeamId', 'linearProjectId', 'sentryProject'] as const);
  for (const key of keys) {
    if (d[key].trim() !== before[key]) settings[key] = d[key].trim();
  }
  if (Object.keys(settings).length) body.settings = settings;
  return body;
}

/** Settings → Projekty: name, description, repository and integration mapping, archive (admins). */
export function EditProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { org } = useSession();
  const { t } = projectMessages.useT();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  // a server from before PLQ-451 (or still unknown) keeps the single "GitHub repository" field
  const reposSupported = useServerCapability('project-repos') === true;
  const repoWebhooks = useServerCapability('repo-webhooks') === true;
  // PLQ-456 (D36): the Linear team is set per board (Tasks → Boards); the project field stays
  // only while it still holds a value from before, so it can be cleared
  const linearBoards = useServerCapability('linear-boards') === true;
  useEffect(() => setDraft(project ? draftOf(project) : null), [project]);

  const save = useMutation({
    mutationFn: (body: UpdateProjectBody) => api.patch<{ project: Project }>(`/api/projects/${project!.id}`, body),
    onSuccess: ({ project: p }, body) => {
      void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      toast.success(body.archived === true ? t('edit.archived', { name: p.name }) : body.archived === false ? t('edit.restored', { name: p.name }) : t('edit.saved'));
      setConfirmArchive(false);
      onClose();
    },
    onError: (err) => toast.error(t('edit.failed'), { description: (err as Error).message }),
  });

  if (!project || !draft) return null;
  const set = (key: keyof Draft) => (e: { target: { value: string } }) => setDraft({ ...draft, [key]: e.target.value });
  const patch = projectPatch(project, draft, !reposSupported);
  const repoInvalid = !reposSupported && draft.githubRepo.trim() !== '' && !GITHUB_REPO_RE.test(draft.githubRepo.trim());
  const archived = project.archivedAt !== null;

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        title={t('edit.title', { name: project.name })}
        description={reposSupported ? t('edit.descriptionRepos') : t('edit.descriptionRepo')}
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
            <Button variant="primary" loading={save.isPending} disabled={!draft.name.trim() || repoInvalid || Object.keys(patch).length === 0} onClick={() => save.mutate(patch)}>
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label={t('name')}>{(p) => <Input {...p} value={draft.name} onChange={set('name')} />}</Field>
          <Field label={t('description')}>{(p) => <Textarea {...p} value={draft.description} onChange={set('description')} rows={3} />}</Field>
          {reposSupported && <ProjectReposSection project={project} />}
          <div className="grid gap-4 sm:grid-cols-2">
            {!reposSupported && (
              <>
                <Field label={t('edit.githubRepo')} help={t('edit.githubRepoHelp')} error={repoInvalid ? t('edit.githubRepoFormat') : undefined}>
                  {(p) => <Input {...p} value={draft.githubRepo} onChange={set('githubRepo')} placeholder={t('edit.githubRepoPlaceholder')} autoComplete="off" />}
                </Field>
                <Field label={t('edit.defaultBranch')} help={t('edit.defaultBranchHelp')}>
                  {(p) => <Input {...p} value={draft.defaultBranch} onChange={set('defaultBranch')} placeholder="main" autoComplete="off" />}
                </Field>
              </>
            )}
            {(!linearBoards || text(project.settings?.linearTeamId) !== '') && (
              <Field label={t('edit.linearTeam')} help={linearBoards ? t('edit.linearTeamHelp') : undefined}>
                {(p) => <Input {...p} value={draft.linearTeamId} onChange={set('linearTeamId')} autoComplete="off" />}
              </Field>
            )}
            <Field label={t('edit.linearProject')}>{(p) => <Input {...p} value={draft.linearProjectId} onChange={set('linearProjectId')} autoComplete="off" />}</Field>
            <Field label={t('edit.sentryProject')} help={repoWebhooks ? t('edit.sentryHelpRepos') : t('edit.sentryHelp')}>
              {(p) => <Input {...p} value={draft.sentryProject} onChange={set('sentryProject')} placeholder="backend" autoComplete="off" />}
            </Field>
          </div>
          {linearBoards && <p className="text-xs text-muted">{t('edit.linearBoardsNote')}</p>}
          <p className="text-xs text-muted">{t('edit.githubTokenNote')}</p>
          {/* module sections (agents: the project's autonomy level, PLQ-430, saved on their own, not with "Save"; PLQ-602: read-only
              summaries of the project's network override, stop rules and gate rules, each linking to its settings tab) */}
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
