import { errorMessage, projectReposResponseSchema, projectResponseSchema, type Project, type ProjectReposResponse, type UpdateProjectBody } from '@hive/contracts';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { draftOf, EMPTY_PROJECT_DRAFT, projectDraftErrors, projectPatch, type ProjectDraft } from '../project-draft';
import { createRepoBody, EMPTY_REPO_DRAFT, nameFromSource, projectRepoKeys, repoDraftErrors, type RepoDraft } from '../project-repos';
import { projectSetupMessages } from '../project-setup.messages';
import { useSession } from '../session';
import { useProjectRepos } from '../use-project-repos';

export interface StepFailure {
  title: string;
  detail: string;
}

const namedRepo = (d: RepoDraft): RepoDraft => ({ ...d, name: nameFromSource(d.source) });

export function useProjectSetup() {
  const { org, setProject: makeCurrent } = useSession();
  const { t } = projectSetupMessages;
  const qc = useQueryClient();
  const [project, setProject] = useState<Project | null>(null);
  const { repos } = useProjectRepos(project?.id);
  const [draft, setDraft] = useState<ProjectDraft>(EMPTY_PROJECT_DRAFT);
  const [repo, setRepo] = useState<RepoDraft>(EMPTY_REPO_DRAFT);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<StepFailure | null>(null);

  const saved = project ? draftOf(project) : EMPTY_PROJECT_DRAFT;
  const draftErrors = projectDraftErrors(saved, draft);
  const repoErrors = repoDraftErrors(namedRepo(repo));
  const repoTyped = repo.source.trim() !== '';
  const patch = project ? projectPatch(project, draft) : {};

  const attempt = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      await work();
      setChecked(false);
      return true;
    } catch (err) {
      setFailure({ title: project ? t('failed.save', { name: project.name }) : t('failed.create'), detail: errorMessage(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const refreshProjects = () => void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });

  const create = () =>
    attempt(async () => {
      try {
        const { project: created } = await api.post('/api/projects', { name: draft.name.trim(), description: draft.description }, projectResponseSchema);
        setProject(created);
        setDraft((d) => ({ ...d, name: created.name }));
        makeCurrent(created.id);
      } finally {
        refreshProjects();
      }
    });

  const save = async (body: UpdateProjectBody): Promise<boolean> => {
    if (!project || Object.keys(body).length === 0) return true;
    return attempt(async () => {
      const { project: updated } = await api.patch(`/api/projects/${project.id}`, body, projectResponseSchema);
      setProject(updated);
      refreshProjects();
    });
  };

  const saveGeneral = (): Promise<boolean> => {
    if (!project) return create();
    const { settings: _later, ...general } = patch;
    return save(general);
  };

  const saveIntegrations = async (): Promise<boolean> => {
    setChecked(true);
    if (draftErrors.sentryProject) return false;
    return save(patch.settings ? { settings: patch.settings } : {});
  };

  const saveRepo = async (): Promise<boolean> => {
    if (!project || !repoTyped) return true;
    setChecked(true);
    if (Object.keys(repoErrors).length > 0) return false;
    const key = projectRepoKeys.project(org.id, project.id);
    return attempt(async () => {
      try {
        const { repos: list } = await api.post(`/api/projects/${project.id}/repos`, createRepoBody(namedRepo(repo)), projectReposResponseSchema);
        qc.setQueryData<ProjectReposResponse>(key, { repos: list });
        setRepo(EMPTY_REPO_DRAFT);
      } finally {
        void qc.invalidateQueries({ queryKey: projectRepoKeys.org(org.id) });
        refreshProjects();
      }
    });
  };

  const forget = () => {
    setChecked(false);
    setFailure(null);
  };

  return {
    project,
    repos,
    draft,
    repo,
    busy,
    failure,
    repoTyped,
    unsaved: repoTyped || (project ? Object.keys(patch).length > 0 : draft.name.trim() !== '' || draft.description.trim() !== ''),
    draftErrors: checked ? draftErrors : {},
    repoErrors: checked ? repoErrors : {},
    changeDraft: (change: Partial<ProjectDraft>) => setDraft((d) => ({ ...d, ...change })),
    changeRepo: (change: Partial<RepoDraft>) => setRepo((d) => ({ ...d, ...change })),
    forget,
    skipRepo: () => setRepo(EMPTY_REPO_DRAFT),
    skipIntegrations: () => setDraft((d) => ({ ...d, linearProjectId: saved.linearProjectId, sentryProject: saved.sentryProject })),
    saveGeneral,
    saveRepo,
    saveIntegrations,
  };
}

export type ProjectSetup = ReturnType<typeof useProjectSetup>;
