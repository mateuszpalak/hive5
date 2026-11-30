import {
  GIT_URL_RE,
  GITHUB_REPO_RE,
  githubRepoOfUrl,
  projectRepoSourceError,
  type CreateProjectRepoBody,
  type Id,
  type Project,
  type ProjectRepo,
  type ProjectRepoSourceKind,
  type ProjectSettings,
  type UpdateProjectRepoBody,
} from '@hive/contracts';
import type { Db, Queryable } from './db.ts';
import { badRequest, conflict, notFound } from './errors.ts';
import { slugify } from './identity.ts';

/**
 * PLQ-451 (D36): a project's repositories (core table `project_repos`).
 *
 * Invariant: a project with at least one repository has exactly one primary repository. After
 * every change the primary repository is mirrored into the legacy `projects.settings` keys
 * (`githubRepo`, `repoPath`, `repoUrl`, `defaultBranch`), which the agents' workspace, the code
 * index and the GitHub access still read (they move to `project_repos` in later D36 steps).
 */

export const REPO_COLS =
  'id, org_id, project_id, slug, name, role, description, source_kind, source, github_repo, default_branch, sentry_project, is_primary AS "primary", position, created_at, updated_at';

/** the legacy settings keys that describe the primary repository */
export const LEGACY_REPO_KEYS = ['githubRepo', 'repoPath', 'repoUrl', 'defaultBranch'] as const;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The repository the legacy settings describe (workspace precedence: repoPath → repoUrl → githubRepo). */
export function legacyRepoOf(settings: ProjectSettings): { sourceKind: ProjectRepoSourceKind; source: string; githubRepo: string | null; defaultBranch: string | null } | null {
  const path = str(settings['repoPath']);
  const url = str(settings['repoUrl']);
  const gh = str(settings.githubRepo);
  const githubRepo = GITHUB_REPO_RE.test(gh) ? gh : null;
  const defaultBranch = str(settings.defaultBranch) || null;
  if (path.startsWith('/')) return { sourceKind: 'path', source: path, githubRepo, defaultBranch };
  if (GIT_URL_RE.test(url)) return { sourceKind: 'url', source: url, githubRepo: githubRepo ?? githubRepoOfUrl(url), defaultBranch };
  if (githubRepo) return { sourceKind: 'github', source: githubRepo, githubRepo, defaultBranch };
  return null;
}

/** The legacy settings keys for a primary repository (null values remove the key). */
export function legacySettingsOf(primary: Pick<ProjectRepo, 'sourceKind' | 'source' | 'githubRepo' | 'defaultBranch'> | null): Record<(typeof LEGACY_REPO_KEYS)[number], string | null> {
  return {
    githubRepo: primary?.githubRepo ?? null,
    repoPath: primary?.sourceKind === 'path' ? primary.source : null,
    repoUrl: primary?.sourceKind === 'url' ? primary.source : null,
    defaultBranch: primary?.defaultBranch ?? null,
  };
}

/** the GitHub name a repository gets: its source for github sources, else the given one or one parsed from a github.com URL */
function githubNameFor(kind: ProjectRepoSourceKind, source: string, given: string | null | undefined): string | null {
  if (kind === 'github') return source;
  if (given) return given;
  return kind === 'url' ? githubRepoOfUrl(source) : null;
}

export async function listProjectRepos(db: Queryable, projectId: Id): Promise<ProjectRepo[]> {
  return db.unsafe<ProjectRepo[]>(`SELECT ${REPO_COLS} FROM project_repos WHERE project_id = $1 ORDER BY is_primary DESC, position, name`, [projectId]);
}

export async function listOrgRepos(db: Queryable, orgId: Id): Promise<ProjectRepo[]> {
  return db.unsafe<ProjectRepo[]>(
    `SELECT r.${REPO_COLS.split(', ').join(', r.')} FROM project_repos r JOIN projects p ON p.id = r.project_id
     WHERE r.org_id = $1 AND p.archived_at IS NULL ORDER BY p.name, r.is_primary DESC, r.position, r.name`,
    [orgId],
  );
}

/** Write the primary repository into the legacy settings keys; returns the updated project. */
async function mirrorPrimary(tx: Queryable, projectId: Id): Promise<Project> {
  const [primary] = await tx.unsafe<ProjectRepo[]>(`SELECT ${REPO_COLS} FROM project_repos WHERE project_id = $1 AND is_primary`, [projectId]);
  const legacy = legacySettingsOf(primary ?? null);
  const set = Object.fromEntries(Object.entries(legacy).filter(([, v]) => v !== null));
  const drop = Object.entries(legacy)
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  const [project] = await tx<Project[]>`
    UPDATE projects SET settings = (settings - ${drop}::text[]) || ${tx.json(set as never)}::jsonb WHERE id = ${projectId}
    RETURNING id, org_id, name, slug, description, settings, created_at, archived_at`;
  return project!;
}

/** Make sure one repository is primary when the project has any (after a delete). */
async function ensurePrimary(tx: Queryable, projectId: Id): Promise<void> {
  await tx.unsafe(
    `UPDATE project_repos SET is_primary = true WHERE id = (
       SELECT id FROM project_repos WHERE project_id = $1 ORDER BY position, created_at LIMIT 1)
     AND NOT EXISTS (SELECT 1 FROM project_repos WHERE project_id = $1 AND is_primary)`,
    [projectId],
  );
}

export interface RepoChange {
  project: Project;
  repos: ProjectRepo[];
}

function uniqueViolation(err: unknown): boolean {
  return (err as { code?: string }).code === '23505';
}

export class ProjectRepos {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async create(project: Project, body: CreateProjectRepoBody): Promise<RepoChange & { repo: ProjectRepo }> {
    const sourceKind = body.sourceKind ?? 'github';
    const source = body.source.trim();
    const slug = body.slug ?? slugify(body.name);
    try {
      return await this.#db.begin(async (tx) => {
        const [stats] = await tx<{ count: number; next: number }[]>`
          SELECT count(*)::int AS count, coalesce(max(position) + 1, 0)::int AS next FROM project_repos WHERE project_id = ${project.id}`;
        const next = stats?.next ?? 0;
        const primary = !stats?.count || body.primary === true;
        if (primary) await tx`UPDATE project_repos SET is_primary = false WHERE project_id = ${project.id} AND is_primary`;
        const [repo] = await tx.unsafe<ProjectRepo[]>(
          `INSERT INTO project_repos (org_id, project_id, slug, name, role, description, source_kind, source, github_repo, default_branch, is_primary, position, sentry_project)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING ${REPO_COLS}`,
          [
            project.orgId,
            project.id,
            slug,
            body.name.trim(),
            body.role ?? 'other',
            body.description ?? '',
            sourceKind,
            source,
            githubNameFor(sourceKind, source, body.githubRepo || null),
            body.defaultBranch || null,
            primary,
            next,
            body.sentryProject || null,
          ],
        );
        const updated = await mirrorPrimary(tx, project.id);
        return { repo: repo!, project: updated, repos: await listProjectRepos(tx, project.id) };
      });
    } catch (err) {
      if (uniqueViolation(err)) throw conflict(`Repozytorium o identyfikatorze „${slug}” już jest w tym projekcie`);
      throw err;
    }
  }

  async update(project: Project, repoId: Id, body: UpdateProjectRepoBody): Promise<RepoChange & { repo: ProjectRepo }> {
    if (Object.keys(body).length === 0) throw badRequest('Brak zmian');
    try {
      return await this.#db.begin(async (tx) => {
        const [current] = await tx.unsafe<ProjectRepo[]>(`SELECT ${REPO_COLS} FROM project_repos WHERE id = $1 AND project_id = $2 FOR UPDATE`, [repoId, project.id]);
        if (!current) throw notFound('Nie znaleziono repozytorium');
        const sourceKind = body.sourceKind ?? current.sourceKind;
        const source = body.source?.trim() ?? current.source;
        const err = projectRepoSourceError(sourceKind, source);
        if (err) throw badRequest(err, [{ path: 'source', message: err }]);
        const given = body.githubRepo === undefined ? (current.sourceKind === 'github' ? null : current.githubRepo) : body.githubRepo || null;
        if (body.primary) await tx`UPDATE project_repos SET is_primary = false WHERE project_id = ${project.id} AND is_primary AND id <> ${repoId}`;
        const [repo] = await tx.unsafe<ProjectRepo[]>(
          `UPDATE project_repos SET name = $3, slug = $4, role = $5, description = $6, source_kind = $7, source = $8, github_repo = $9,
             default_branch = $10, is_primary = $11, position = $12, sentry_project = $13
           WHERE id = $1 AND project_id = $2 RETURNING ${REPO_COLS}`,
          [
            repoId,
            project.id,
            body.name?.trim() ?? current.name,
            body.slug ?? current.slug,
            body.role ?? current.role,
            body.description ?? current.description,
            sourceKind,
            source,
            githubNameFor(sourceKind, source, given),
            body.defaultBranch === undefined ? current.defaultBranch : body.defaultBranch || null,
            body.primary === true || current.primary,
            body.position ?? current.position,
            body.sentryProject === undefined ? (current.sentryProject ?? null) : body.sentryProject || null,
          ],
        );
        const updated = await mirrorPrimary(tx, project.id);
        return { repo: repo!, project: updated, repos: await listProjectRepos(tx, project.id) };
      });
    } catch (err) {
      if (uniqueViolation(err)) throw conflict(`Repozytorium o identyfikatorze „${body.slug ?? ''}” już jest w tym projekcie`);
      throw err;
    }
  }

  /** Remove a repository; when it was primary, the next one (by position) becomes primary. */
  async remove(project: Project, repoId: Id): Promise<RepoChange & { repo: ProjectRepo }> {
    return this.#db.begin(async (tx) => {
      const [repo] = await tx.unsafe<ProjectRepo[]>(`DELETE FROM project_repos WHERE id = $1 AND project_id = $2 RETURNING ${REPO_COLS}`, [repoId, project.id]);
      if (!repo) throw notFound('Nie znaleziono repozytorium');
      await ensurePrimary(tx, project.id);
      const updated = await mirrorPrimary(tx, project.id);
      return { repo, project: updated, repos: await listProjectRepos(tx, project.id) };
    });
  }

  /**
   * Backward compatibility: a project created or patched with the legacy repository keys in
   * `settings` (API clients from before PLQ-451) gets its primary repository from them. No
   * repository in the settings → the primary repository is removed (the next one becomes primary).
   * Returns null when the settings did not touch the repository keys.
   */
  async syncFromSettings(tx: Queryable, project: Project, touched: Record<string, unknown>): Promise<RepoChange | null> {
    if (!LEGACY_REPO_KEYS.some((k) => k in touched)) return null;
    const legacy = legacyRepoOf(project.settings ?? {});
    const [primary] = await tx.unsafe<ProjectRepo[]>(`SELECT ${REPO_COLS} FROM project_repos WHERE project_id = $1 AND is_primary FOR UPDATE`, [project.id]);
    if (legacy && primary) {
      await tx`
        UPDATE project_repos SET source_kind = ${legacy.sourceKind}, source = ${legacy.source}, github_repo = ${legacy.githubRepo}, default_branch = ${legacy.defaultBranch}
        WHERE id = ${primary.id}`;
    } else if (legacy) {
      const [stats] = await tx<{ next: number }[]>`SELECT coalesce(max(position) + 1, 0)::int AS next FROM project_repos WHERE project_id = ${project.id}`;
      const next = stats?.next ?? 0;
      const name = (/([^/:]+?)(?:\.git)?\/?$/.exec(legacy.source)?.[1] ?? project.name).slice(0, 120);
      let slug = project.slug;
      const [taken] = await tx<{ id: Id }[]>`SELECT id FROM project_repos WHERE project_id = ${project.id} AND slug = ${slug}`;
      if (taken) slug = `${slug.slice(0, 54)}-${next}`;
      await tx`
        INSERT INTO project_repos (org_id, project_id, slug, name, source_kind, source, github_repo, default_branch, is_primary, position)
        VALUES (${project.orgId}, ${project.id}, ${slug}, ${name}, ${legacy.sourceKind}, ${legacy.source}, ${legacy.githubRepo}, ${legacy.defaultBranch}, true, ${next})`;
    } else if (primary) {
      await tx`DELETE FROM project_repos WHERE id = ${primary.id}`;
      await ensurePrimary(tx, project.id);
    } else {
      return null;
    }
    const updated = await mirrorPrimary(tx, project.id);
    return { project: updated, repos: await listProjectRepos(tx, project.id) };
  }
}
