import type { DashboardDecision, DashboardQuery, Id, IsoDate, ServerMessage, WorkStreamStatus } from '@hive/contracts';
import { sm, type Queryable } from '../../../sdk.ts';

const MAX_LISTED = 30;

interface WaitingStream {
  id: Id;
  projectId: Id;
  title: string;
  status: WorkStreamStatus;
  updatedAt: IsoDate;
  failedTask: string | null;
}

export async function streamDecisions(db: Queryable, q: DashboardQuery, t: (m: ServerMessage) => string): Promise<DashboardDecision[]> {
  const rows = await db<WaitingStream[]>`
    SELECT s.id, s.project_id, s.title, s.status, s.updated_at, failed.key AS failed_task
    FROM workflow_streams s
    LEFT JOIN LATERAL (SELECT key FROM workflow_stream_tasks t WHERE t.stream_id = s.id AND t.state = 'failed' ORDER BY t.updated_at DESC LIMIT 1) failed ON true
    WHERE s.org_id = ${q.orgId} AND s.created_by = ${q.userId} ${q.projectId ? db`AND s.project_id = ${q.projectId}` : db``}
      AND (s.status IN ('proposed', 'plan_failed') OR (s.status = 'running' AND (s.budget_hit_at IS NOT NULL OR failed.key IS NOT NULL)))
    ORDER BY s.updated_at DESC LIMIT ${MAX_LISTED}`;
  return rows.map((s) => {
    const notice = s.status === 'proposed' ? 'Proposed' : s.status === 'plan_failed' ? 'PlanFailed' : s.failedTask ? 'TaskFailed' : 'Budget';
    return {
      key: `work_stream:${s.id}:${notice}`,
      kind: 'work_stream',
      title: t(sm(`notify.stream${notice}`, { title: s.title })),
      detail: t(sm(`notify.stream${notice}Body`)),
      link: `/workflows/streams/${s.id}`,
      createdAt: s.updatedAt,
      projectId: s.projectId,
      ref: { streamId: s.id },
    };
  });
}
