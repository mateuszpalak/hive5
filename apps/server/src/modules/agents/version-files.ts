import { parseDeviceWorkspace, withoutMcpOrigins, type Id, type VersionFiles } from '@hive/contracts';
import * as repo from './repo.ts';
import { egressFor, type RunBackendDeps } from './run/backends/backend.ts';

export async function filesOfVersion(d: Pick<RunBackendDeps, 'ctx' | 'egress'>, { orgId, versionId }: { orgId: Id; versionId: Id }): Promise<VersionFiles | null> {
  const [row] = await d.ctx.db<{ runId: Id; commitSha: string; treeSha: string; workspace: string }[]>`
    SELECT v.run_id, v.commit_sha, v.tree_sha, r.workspace
    FROM agent_result_versions v JOIN agent_result_reviews r ON r.id = v.review_id
    WHERE v.id = ${versionId} AND r.org_id = ${orgId}`;
  const cwd = parseDeviceWorkspace(row?.workspace)?.cwd;
  const run = row && (await repo.getRun(d.ctx.db, row.runId));
  const agent = run && (await repo.getAgent(d.ctx.db, run.agentId));
  if (!row || !cwd || !run || !agent) return null;
  const egress = await egressFor(d, agent, { context: run.context }, [], true);
  return { cwd, commit: row.commitSha, tree: row.treeSha, network: egress ? withoutMcpOrigins(egress.network) : null };
}
