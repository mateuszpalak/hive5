import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Workflow } from 'lucide-react';
import type { WorkflowDefinition } from '@hive/contracts';
import { api, GROUP, useSession, type PaletteItem, type PaletteSource, type PaletteSourceInput, type PaletteSourceResult } from '@/shell';

/** PLQ-635 (PLQ-624): workflow definitions in the ⌘K palette, moved out of the shell. */
function useWorkflowItems({ open }: PaletteSourceInput): PaletteSourceResult {
  const { org } = useSession();
  const workflows = useQuery({
    queryKey: ['palette', 'workflows', org.id],
    queryFn: () => api.get<{ workflows: WorkflowDefinition[] }>('/api/workflows').then((r) => r.workflows),
    staleTime: 60_000,
    enabled: open,
  });
  const items = useMemo<PaletteItem[]>(
    () =>
      (workflows.data ?? []).map((w) => ({
        key: `workflow:${w.id}`,
        kind: 'workflow',
        label: w.name,
        hint: w.description || undefined,
        keywords: [w.slug],
        group: GROUP.workflows,
        to: `/workflows/${w.id}`,
        icon: Workflow,
      })),
    [workflows.data],
  );
  return { items };
}

export const workflowsPaletteSources: PaletteSource[] = [{ id: 'workflows.list', useItems: useWorkflowItems }];
