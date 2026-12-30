import type { ReviewEvidenceSlotProps } from '@/shell';
import { EvidencePackView } from './EvidencePack';

export function ReviewEvidence({ workflowRunId }: ReviewEvidenceSlotProps) {
  return <EvidencePackView runId={workflowRunId} decided={false} readOnly />;
}
