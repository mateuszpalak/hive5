import type { Id, ResultVersionRef, WorkflowNode } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import type { ExecContext } from '../executors/context.ts';
import { extractJsonBlock } from '../executors/output.ts';
import type { RunRow, StepRow } from '../types.ts';
import { evidenceCriteriaName } from './config.ts';
import { duplicateIds, parseCriteria, type ParsedCriterion } from './criteria.ts';
import { evidenceInstructions, parseReport } from './report.ts';
import { approvedDocuments, flowRunIds, insertEvidence, latestDocument } from './store.ts';

export async function currentCriteria(db: Queryable, runId: Id, name: string): Promise<ParsedCriterion[]> {
  const [approved] = await approvedDocuments(db, runId, name);
  return parseCriteria((approved ?? (await latestDocument(db, runId, name)))?.body ?? '');
}

export async function currentVersion(ctx: ModuleContext, db: Queryable, run: Pick<RunRow, 'id' | 'orgId'>): Promise<ResultVersionRef | null> {
  const agents = ctx.services.optional('agents');
  return agents ? agents.latestResultVersion({ orgId: run.orgId, workflowRunIds: await flowRunIds(db, run.id) }) : null;
}

function authorOf(step: StepRow, node: WorkflowNode): string {
  const name = step.meta['remoteAgentId'] ? step.output?.['remoteAgentName'] : step.meta['agentRunId'] ? step.output?.['agentName'] : null;
  return typeof name === 'string' && name ? name : node.label || node.id;
}

export async function recordAgentEvidence(ctx: ModuleContext, tx: Queryable, run: RunRow, step: StepRow, node: WorkflowNode): Promise<void> {
  const name = node.kind === 'agent' ? evidenceCriteriaName(node) : null;
  const byAgent = typeof step.meta['agentRunId'] === 'string' || typeof step.meta['remoteAgentId'] === 'string';
  if (!name || !byAgent || step.output?.['manual'] === true) return;
  const result = step.output?.['result'];
  const report = parseReport(typeof result === 'string' ? extractJsonBlock(result) : null);
  if (!report.length) return;
  const criteria = await currentCriteria(tx, run.id, name);
  const ambiguous = new Set(duplicateIds(criteria));
  const version = await currentVersion(ctx, tx, run).catch((err: unknown) => {
    ctx.log.warn({ err, runId: run.id }, 'result version of the evidence could not be read');
    return null;
  });
  for (const entry of report) {
    const criterion = ambiguous.has(entry.id) ? undefined : criteria.find((c) => c.id === entry.id);
    await insertEvidence(tx, {
      orgId: run.orgId,
      runId: run.id,
      stepId: step.id,
      criterionId: entry.id,
      criterionKey: criterion?.key ?? null,
      criterionText: criterion?.text ?? null,
      source: 'agent',
      status: entry.status,
      note: entry.note,
      proofs: entry.proofs,
      versionId: version?.id ?? null,
      version: version?.version ?? null,
      agentRunId: typeof step.meta['agentRunId'] === 'string' ? step.meta['agentRunId'] : null,
      authorName: authorOf(step, node),
      createdBy: null,
    });
  }
}

export async function evidencePrompt(ec: Pick<ExecContext, 'ctx' | 'run' | 'node'>, prompt: string): Promise<string> {
  const name = evidenceCriteriaName(ec.node);
  return name ? `${prompt}\n\n${evidenceInstructions(name, await currentCriteria(ec.ctx.db, ec.run.id, name))}` : prompt;
}
