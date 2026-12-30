import type { Id, IsoDate } from './primitives.ts';

export interface ProjectSettings {
  githubRepo?: string;
  defaultBranch?: string;
  linearTeamId?: string;
  linearProjectId?: string;
  linearProjectIds?: string[];
  sentryProject?: string;
  [key: string]: unknown;
}

export const LINEAR_NO_PROJECT = 'none';

export interface Project {
  id: Id;
  orgId: Id;
  name: string;
  slug: string;
  description: string;
  settings: ProjectSettings;
  createdAt: IsoDate;
  archivedAt: IsoDate | null;
}

export const PROJECT_REPO_ROLES = ['service', 'frontend', 'library', 'infra', 'docs', 'other'] as const;
export type ProjectRepoRole = (typeof PROJECT_REPO_ROLES)[number];

export const PROJECT_REPO_SOURCE_KINDS = ['github', 'url', 'path'] as const;
export type ProjectRepoSourceKind = (typeof PROJECT_REPO_SOURCE_KINDS)[number];

export interface ProjectRepo {
  id: Id;
  orgId: Id;
  projectId: Id;
  slug: string;
  name: string;
  role: ProjectRepoRole;
  description: string;
  sourceKind: ProjectRepoSourceKind;
  source: string;
  githubRepo: string | null;
  defaultBranch: string | null;
  sentryProject?: string | null;
  primary: boolean;
  position: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}
