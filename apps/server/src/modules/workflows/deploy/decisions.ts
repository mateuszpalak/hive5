import { roleAtLeast, type DashboardDecision, type DashboardQuery } from '@hive/contracts';
import { renderServerMessage, sm, type Queryable } from '../../../sdk.ts';
import { openRegressionsFor } from './store.ts';
import { figureTexts, readFigures } from './view.ts';

export async function regressionDecisions(db: Queryable, q: DashboardQuery): Promise<DashboardDecision[]> {
  const locale = q.locale ?? 'en';
  const open = await openRegressionsFor(db, { orgId: q.orgId, userId: q.userId, admin: roleAtLeast(q.role, 'admin'), projectId: q.projectId });
  return open.map((r) => ({
    key: `deploy_regression:${r.id}`,
    kind: 'deploy_regression',
    title: renderServerMessage(locale, sm(r.reason === 'new_error' ? 'deployRegression.newError' : 'deployRegression.title', { repo: r.repo, number: r.number })),
    detail: renderServerMessage(locale, sm('deployRegression.detail', figureTexts(locale, readFigures(r.figures)))),
    link: `/workflows/runs/${r.runId}`,
    createdAt: r.finishedAt,
    projectId: r.projectId,
    ref: { runId: r.runId, checkId: r.id },
    from: r.workflowName,
  }));
}
