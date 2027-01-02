import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { evidencePackResponseSchema, type AddEvidenceFields, type Id } from '@hive/contracts';
import { api, useWsEvent } from '@/shell';
import { wfKeys } from '../api';

const REFRESH_MS = 60_000;

const evidenceKey = (runId: Id) => [...wfKeys.run(runId), 'evidence'] as const;
const evidencePath = (runId: Id) => `/api/workflows/runs/${runId}/evidence`;

export function useEvidencePack(runId: Id) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: evidenceKey(runId) });
  useWsEvent('workflow.evidence.changed', (p) => {
    if (p.runId === runId) refresh();
  });
  useWsEvent('workflow.step.updated', (p) => {
    if (p.runId === runId && p.step.status !== 'running') refresh();
  });
  useWsEvent('agent.review.changed', refresh);
  return useQuery({ queryKey: evidenceKey(runId), queryFn: () => api.get(evidencePath(runId), evidencePackResponseSchema).then((r) => r.pack), refetchInterval: REFRESH_MS });
}

export function useAddEvidence(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ fields, file }: { fields: AddEvidenceFields; file: File | null }) => {
      const form = new FormData();
      for (const [name, value] of Object.entries(fields)) if (value) form.append(name, value);
      if (file) form.append('file', file, file.name);
      return api.post(evidencePath(runId), form, evidencePackResponseSchema);
    },
    onSuccess: ({ pack }) => qc.setQueryData(evidenceKey(runId), pack),
    onError: () => void qc.invalidateQueries({ queryKey: evidenceKey(runId) }),
  });
}

export function useRunCommandChecks(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (versionId: Id) => api.post(`${evidencePath(runId)}/commands`, { versionId }, evidencePackResponseSchema),
    onSuccess: ({ pack }) => qc.setQueryData(evidenceKey(runId), pack),
    onError: () => void qc.invalidateQueries({ queryKey: evidenceKey(runId) }),
  });
}
