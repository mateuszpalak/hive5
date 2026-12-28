import { createHash } from 'node:crypto';
import type { EnvironmentReport, Id, RepoEnvironment, RepoEnvironmentCommands, RunEnvironment } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';

export type StoredReport = Omit<EnvironmentReport, 'reason'> & Pick<RunEnvironment, 'reason'>;

interface RepoEnvironmentRow extends RepoEnvironmentCommands {
  repoId: Id;
  fingerprint: string;
  updatedAt: Date | string;
  editorId: Id | null;
  editorName: string | null;
  consent: string | null;
}

export function environmentFingerprint(c: RepoEnvironmentCommands): string {
  return createHash('sha256')
    .update(JSON.stringify([c.setup, c.start, c.port, c.healthPath, c.variables]))
    .digest('hex');
}

function toRepoEnvironment(row: RepoEnvironmentRow): RepoEnvironment {
  const { editorId, editorName, consent, updatedAt, ...environment } = row;
  return {
    ...environment,
    updatedBy: editorId ? { id: editorId, name: editorName ?? '' } : null,
    updatedAt: new Date(updatedAt).toISOString(),
    allowedOnMyDevices: consent === row.fingerprint,
  };
}

export class EnvironmentsRepo {
  readonly #db: ModuleContext['db'];

  constructor(db: ModuleContext['db']) {
    this.#db = db;
  }

  async list(orgId: Id, userId: Id, repoId: Id | null = null): Promise<RepoEnvironment[]> {
    const rows = await this.#db<RepoEnvironmentRow[]>`
      SELECT e.repo_id, e.setup, e.start, e.port, e.health_path, e.variables, e.fingerprint, e.updated_at,
             u.id AS editor_id, u.name AS editor_name, c.fingerprint AS consent
      FROM runner_repo_environments e
      LEFT JOIN users u ON u.id = e.updated_by
      LEFT JOIN runner_environment_consents c ON c.repo_id = e.repo_id AND c.user_id = ${userId}
      WHERE e.org_id = ${orgId} AND (${repoId}::uuid IS NULL OR e.repo_id = ${repoId}::uuid)
      ORDER BY e.updated_at DESC`;
    return rows.map(toRepoEnvironment);
  }

  async forUser(orgId: Id, repoId: Id, userId: Id): Promise<RepoEnvironment | null> {
    return (await this.list(orgId, userId, repoId))[0] ?? null;
  }

  async save(orgId: Id, repoId: Id, userId: Id, c: RepoEnvironmentCommands): Promise<void> {
    await this.#db`
      INSERT INTO runner_repo_environments (repo_id, org_id, setup, start, port, health_path, variables, fingerprint, updated_by)
      VALUES (${repoId}, ${orgId}, ${c.setup}, ${c.start}, ${c.port}, ${c.healthPath}, ${c.variables}, ${environmentFingerprint(c)}, ${userId})
      ON CONFLICT (repo_id) DO UPDATE SET
        setup = excluded.setup, start = excluded.start, port = excluded.port, health_path = excluded.health_path,
        variables = excluded.variables, fingerprint = excluded.fingerprint, updated_by = excluded.updated_by, updated_at = now()`;
  }

  async remove(orgId: Id, repoId: Id): Promise<boolean> {
    const rows = await this.#db`DELETE FROM runner_repo_environments WHERE repo_id = ${repoId} AND org_id = ${orgId} RETURNING repo_id`;
    return rows.length > 0;
  }

  async allow(orgId: Id, repoId: Id, userId: Id, fingerprint: string): Promise<boolean> {
    const rows = await this.#db`
      INSERT INTO runner_environment_consents (repo_id, user_id, org_id, fingerprint)
      SELECT repo_id, ${userId}, org_id, fingerprint FROM runner_repo_environments
      WHERE repo_id = ${repoId} AND org_id = ${orgId} AND fingerprint = ${fingerprint}
      ON CONFLICT (repo_id, user_id) DO UPDATE SET fingerprint = excluded.fingerprint, created_at = now()
      RETURNING repo_id`;
    return rows.length > 0;
  }

  async withdraw(orgId: Id, repoId: Id, userId: Id): Promise<void> {
    await this.#db`DELETE FROM runner_environment_consents WHERE repo_id = ${repoId} AND org_id = ${orgId} AND user_id = ${userId}`;
  }

  async begin(run: Pick<RunEnvironment, 'runId' | 'deviceId' | 'repoId' | 'projectId'> & { orgId: Id }, report: StoredReport): Promise<void> {
    await this.#db`
      INSERT INTO runner_run_environments (run_id, org_id, device_id, repo_id, project_id, report)
      VALUES (${run.runId}, ${run.orgId}, ${run.deviceId}, ${run.repoId}, ${run.projectId}, ${this.#db.json(report as never)})
      ON CONFLICT (run_id) DO UPDATE SET device_id = excluded.device_id, report = excluded.report, seq = 0, updated_at = now()`;
  }

  async report(runId: Id, report: EnvironmentReport, seq: number): Promise<void> {
    await this.#db`
      UPDATE runner_run_environments SET report = ${this.#db.json(report as never)}, seq = ${seq}, updated_at = now()
      WHERE run_id = ${runId} AND seq < ${seq}`;
  }

  async ofRun(runId: Id): Promise<RunEnvironment | null> {
    const [row] = await this.#db<(Pick<RunEnvironment, 'runId' | 'deviceId' | 'repoId' | 'projectId'> & { report: StoredReport; updatedAt: Date | string })[]>`
      SELECT run_id, device_id, repo_id, project_id, report, updated_at FROM runner_run_environments WHERE run_id = ${runId}`;
    if (!row) return null;
    const { report, updatedAt, ...run } = row;
    return { ...run, ...report, updatedAt: new Date(updatedAt).toISOString() };
  }
}
