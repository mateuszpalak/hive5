import { readinessItemSchema, type Id, type ReadinessReport } from '@hive/contracts';
import { decodeJsonArray, type ModuleContext } from '../../sdk.ts';

const KEPT_REPORTS = 10;

interface ReportRow {
  id: Id;
  repoId: Id;
  branch: string | null;
  commitSha: string | null;
  items: unknown;
  createdAt: Date | string;
  checkerId: Id | null;
  checkerName: string | null;
}

export class ReadinessRepo {
  readonly #db: ModuleContext['db'];
  readonly #log: ModuleContext['log'];

  constructor({ db, log }: Pick<ModuleContext, 'db' | 'log'>) {
    this.#db = db;
    this.#log = log;
  }

  async add(orgId: Id, repoId: Id, userId: Id, report: Pick<ReadinessReport, 'branch' | 'commit' | 'items'>): Promise<void> {
    await this.#db`
      INSERT INTO readiness_reports (org_id, repo_id, branch, commit_sha, items, checked_by)
      VALUES (${orgId}, ${repoId}, ${report.branch}, ${report.commit}, ${this.#db.json(report.items as never)}, ${userId})`;
    await this.#db`
      DELETE FROM readiness_reports WHERE repo_id = ${repoId} AND id NOT IN (
        SELECT id FROM readiness_reports WHERE repo_id = ${repoId} ORDER BY created_at DESC LIMIT ${KEPT_REPORTS})`;
  }

  async lastTwo(orgId: Id, repoIds: readonly Id[]): Promise<Map<Id, ReadinessReport[]>> {
    const rows = await this.#db<ReportRow[]>`
      SELECT r.id, r.repo_id, r.branch, r.commit_sha, r.items, r.created_at, u.id AS checker_id, u.name AS checker_name
      FROM (SELECT *, row_number() OVER (PARTITION BY repo_id ORDER BY created_at DESC) AS age FROM readiness_reports
            WHERE org_id = ${orgId} AND repo_id = ANY(${[...repoIds]}::uuid[])) r
      LEFT JOIN users u ON u.id = r.checked_by
      WHERE r.age <= 2 ORDER BY r.created_at DESC`;
    const byRepo = new Map<Id, ReadinessReport[]>();
    for (const row of rows) byRepo.set(row.repoId, [...(byRepo.get(row.repoId) ?? []), this.#toReport(row)]);
    return byRepo;
  }

  #toReport(row: ReportRow): ReadinessReport {
    return {
      checkedAt: new Date(row.createdAt).toISOString(),
      checkedBy: row.checkerId ? { id: row.checkerId, name: row.checkerName ?? '' } : null,
      branch: row.branch,
      commit: row.commitSha,
      items: decodeJsonArray(readinessItemSchema, row.items, { log: this.#log, column: 'readiness_reports.items', rowId: row.id }),
    };
  }
}
