import { useQuery } from '@tanstack/react-query';
import { documentReviewResponseSchema, type Id } from '@hive/contracts';
import { api } from '@/shell';
import { wfKeys } from '../api';

export function useDocumentReview(runId: Id, nodeId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...wfKeys.run(runId), 'document-review', nodeId],
    enabled,
    queryFn: () => api.get(`/api/workflows/runs/${runId}/approvals/${encodeURIComponent(nodeId)}/document`, documentReviewResponseSchema).then((r) => r.review),
  });
}
