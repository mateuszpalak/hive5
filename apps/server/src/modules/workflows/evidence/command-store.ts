import type { CommandCheckReason, Id, IsoDate, ResultVersionRef } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';

export interface CommandCheckRow {
  id: Id;
  runId: Id;
  versionId: Id;
  version: number;
  commitSha: string;
  name: string;
  command: string;
  startedByName: string;
  reason: CommandCheckReason | null;
  detail: string | null;
  exitCode: number | null;
  output: string | null;
  createdAt: IsoDate;
  finishedAt: IsoDate | null;
}

export type CommandCheckEnd = Pick<CommandCheckRow, 'reason' | 'detail' | 'exitCode' | 'output'>;

export interface NewCommandChecks {
  orgId: Id;
  runId: Id;
  version: ResultVersionRef;
  deviceId: Id;
  startedBy: { id: Id; name: string };
  commands: readonly { name: string; command: string }[];
}

export async function listCommandChecks(db: Queryable, runIds: readonly Id[]): Promise<CommandCheckRow[]> {
  return db<CommandCheckRow[]>`
    SELECT id, run_id, version_id, version, commit_sha, name, command, started_by_name, reason, detail, exit_code::float8 AS exit_code, output, created_at, finished_at
    FROM workflow_command_checks WHERE run_id = ANY(${[...runIds]}::uuid[]) ORDER BY created_at, id`;
}

export async function startCommandChecks(db: Queryable, c: NewCommandChecks): Promise<Map<string, Id>> {
  const ids = new Map<string, Id>();
  for (const { name, command } of c.commands) {
    const [row] = await db<{ id: Id }[]>`
      INSERT INTO workflow_command_checks (org_id, run_id, version_id, version, commit_sha, name, command, device_id, started_by, started_by_name)
      VALUES (${c.orgId}, ${c.runId}, ${c.version.id}, ${c.version.version}, ${c.version.commitSha}, ${name}, ${command}, ${c.deviceId}, ${c.startedBy.id}, ${c.startedBy.name})
      RETURNING id`;
    ids.set(name, row!.id);
  }
  return ids;
}

export async function endCommandCheck(db: Queryable, id: Id, end: CommandCheckEnd): Promise<void> {
  await db`
    UPDATE workflow_command_checks SET reason = ${end.reason}, detail = ${end.detail}, exit_code = ${end.exitCode}, output = ${end.output}, finished_at = clock_timestamp()
    WHERE id = ${id} AND finished_at IS NULL`;
}

export async function endInterruptedCommandChecks(db: Queryable): Promise<void> {
  await db`UPDATE workflow_command_checks SET reason = 'interrupted', finished_at = clock_timestamp() WHERE finished_at IS NULL`;
}
