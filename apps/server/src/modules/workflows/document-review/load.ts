import type { DocumentReview, Id, IsoDate, WorkflowGraph } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import { parseCriteria } from '../evidence/criteria.ts';
import { graphCriteriaName } from '../evidence/config.ts';
import { artifactSpec } from '../executors/output.ts';
import * as store from '../store.ts';
import type { WorkflowApproval } from '../types.ts';
import { changesBetween } from './changes.ts';
import { parseQuestions } from './questions.ts';

interface Version {
  id: Id;
  title: string;
  body: string;
  createdAt: IsoDate;
}

function requirementNames(graph: WorkflowGraph): Set<string> {
  const names = graph.nodes.flatMap((node) => {
    const spec = artifactSpec(node.config, node);
    return spec?.docType === 'prd' ? [spec.name] : [];
  });
  const criteria = graphCriteriaName(graph);
  return new Set(criteria ? [...names, criteria] : names);
}

const at = (date: IsoDate) => new Date(date).getTime();

function sinceLastDecision(approvals: readonly WorkflowApproval[], versions: readonly Version[], name: string): DocumentReview['since'] {
  const decided = approvals
    .filter((a) => a.decidedAt && (a.status === 'approved' || a.status === 'rejected') && a.requiredArtifacts.includes(name))
    .sort((a, b) => at(a.decidedAt!) - at(b.decidedAt!))
    .at(-1);
  if (!decided) return null;
  const seen = versions.findLastIndex((v) => at(v.createdAt) <= at(decided.decidedAt!));
  if (seen < 0 || seen === versions.length - 1) return null;
  return {
    version: seen + 1,
    decision: decided.status === 'approved' ? 'approve' : 'reject',
    comment: decided.comment,
    changes: changesBetween(versions[seen]!.body, versions.at(-1)!.body),
  };
}

export async function loadDocumentReview(db: Queryable, input: { runId: Id; nodeId: string; graph: WorkflowGraph }): Promise<DocumentReview | null> {
  const { runId } = input;
  const approvals = await store.listApprovals(db, runId);
  const gate = approvals.find((a) => a.nodeId === input.nodeId && a.status === 'pending');
  const requirements = requirementNames(input.graph);
  const name = gate?.requiredArtifacts.find((artifact) => requirements.has(artifact));
  if (!name) return null;
  const versions = await db<Version[]>`
    SELECT id, title, coalesce(body, '') AS body, created_at FROM workflow_artifacts
    WHERE run_id = ${runId} AND name = ${name} ORDER BY created_at, id`;
  const latest = versions.at(-1);
  if (!latest) return null;
  const { questions, more } = parseQuestions(latest.body);
  return {
    runId,
    artifactId: latest.id,
    title: latest.title,
    version: versions.length,
    questions,
    moreQuestions: more,
    since: sinceLastDecision(approvals, versions, name),
    criteria: parseCriteria(latest.body),
    body: latest.body,
  };
}
