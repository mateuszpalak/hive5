import { SENTRY_PROJECT_RE, type Project, type UpdateProjectBody } from '@hive/contracts';
import { projectMessages } from './project.messages';

export interface ProjectDraft {
  name: string;
  description: string;
  linearTeamId: string;
  linearProjectId: string;
  sentryProject: string;
}

export type ProjectDraftErrors = Partial<Record<keyof ProjectDraft, string>>;

export const EMPTY_PROJECT_DRAFT: ProjectDraft = { name: '', description: '', linearTeamId: '', linearProjectId: '', sentryProject: '' };

const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function draftOf(project: Project): ProjectDraft {
  const s = project.settings ?? {};
  return {
    name: project.name,
    description: project.description,
    linearTeamId: text(s.linearTeamId),
    linearProjectId: text(s.linearProjectId),
    sentryProject: text(s.sentryProject),
  };
}

export function projectPatch(project: Project, d: ProjectDraft): UpdateProjectBody {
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

export function projectDraftErrors(before: ProjectDraft, d: ProjectDraft): ProjectDraftErrors {
  const errors: ProjectDraftErrors = {};
  if (!d.name.trim()) errors.name = projectMessages.t('repo.err.name');
  const sentry = d.sentryProject.trim();
  if (sentry && sentry !== before.sentryProject && !SENTRY_PROJECT_RE.test(sentry)) errors.sentryProject = projectMessages.t('repo.err.sentry');
  return errors;
}
