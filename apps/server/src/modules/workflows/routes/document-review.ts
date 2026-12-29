import { routeParams } from '../../../sdk.ts';
import { loadDocumentReview } from '../document-review/load.ts';
import { nodeParams, type WorkflowRoutes } from './context.ts';

export function registerDocumentReviewRoutes({ ctx, mod, member, loadParticipantRun }: WorkflowRoutes): void {
  ctx.app.get('/runs/:runId/approvals/:nodeId/document', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const run = await loadParticipantRun(req, runId);
    const graph = await mod.engine.graphFor(run.workflowId, run.workflowVersion);
    return { review: await loadDocumentReview(ctx.db, { runId, nodeId, graph }) };
  });
}
