import type { AddEvidenceFields, Id, WorkflowGraph } from '@hive/contracts';
import { badRequest, conflict, sm, type ModuleContext } from '../../../sdk.ts';
import * as store from '../store.ts';
import { TERMINAL } from '../engine/core.ts';
import type { RunRow } from '../types.ts';
import { graphCriteriaName } from './config.ts';
import type { StoredFile } from './files.ts';
import { currentCriteria, currentVersion } from './record.ts';
import type { StoredProof } from './report.ts';
import { insertEvidence, insertEvidenceFile } from './store.ts';

export function assertCanAddEvidence(run: Pick<RunRow, 'status'>, graph: WorkflowGraph): string {
  const name = graphCriteriaName(graph);
  if (!name) throw badRequest(sm('evidenceNotUsed'));
  if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyEnded'));
  return name;
}

export async function addPersonEvidence(ctx: ModuleContext, input: { run: RunRow; graph: WorkflowGraph; userId: Id; fields: AddEvidenceFields; file: StoredFile | null }): Promise<void> {
  const { fields, file, userId } = input;
  if (!fields.note && !fields.url && !file) throw badRequest(sm('evidenceNeedsProof'));
  await ctx.db.begin(async (tx) => {
    const run = await store.getRunRow(tx, input.run.id, { forUpdate: true });
    if (!run) throw conflict(sm('runAlreadyEnded'));
    const name = assertCanAddEvidence(run, input.graph);
    const criterion = (await currentCriteria(tx, run.id, name)).find((c) => c.key === fields.criterionKey);
    const version = await currentVersion(ctx, tx, run);
    if (!criterion || (version?.id ?? null) !== fields.versionId) throw conflict(sm('evidenceChanged'));
    const proofs: StoredProof[] = [
      ...(fields.url ? [{ kind: 'link' as const, url: fields.url, label: null }] : []),
      ...(file ? [{ kind: 'file' as const, fileId: await insertEvidenceFile(tx, { ...file, orgId: run.orgId, runId: run.id, uploadedBy: userId }) }] : []),
    ];
    await insertEvidence(tx, {
      orgId: run.orgId,
      runId: run.id,
      stepId: null,
      criterionId: criterion.id,
      criterionKey: criterion.key,
      criterionText: criterion.text,
      source: 'person',
      status: fields.status,
      note: fields.note || null,
      proofs,
      versionId: version?.id ?? null,
      version: version?.version ?? null,
      agentRunId: null,
      authorName: null,
      createdBy: userId,
    });
  });
  await ctx.audit({
    orgId: input.run.orgId,
    actor: { kind: 'user', id: userId },
    action: 'workflow.evidence.added',
    target: input.run.id,
    data: { criterion: fields.criterionKey, status: fields.status, file: file !== null },
  });
  await ctx.bus.emit('workflow.evidence.changed', { runId: input.run.id }, { audience: { topic: `workflow.run:${input.run.id}` } });
}
