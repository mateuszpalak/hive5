import { useQueries } from '@tanstack/react-query';
import { Plug, ShieldCheck, Sparkles } from 'lucide-react';
import { api, useSession } from '@/shell';
import { Badge } from '@/ui';
import { mkKeys } from '../marketplace/api';
import type { CatalogItemDetail, CatalogItemView } from '../marketplace/types';
import { PERMISSIONS } from './format';

/** Details of every agent template (role, needs) — the same cache entries as the marketplace item page. */
export function useTemplateDetails(items: CatalogItemView[]) {
  const { org } = useSession();
  return useQueries({
    queries: items.map((i) => ({
      queryKey: mkKeys.item(org.id, 'agent', i.slug),
      queryFn: () => api.get<{ item: CatalogItemDetail }>(`/api/marketplace/items/agent/${i.slug}`).then((r) => r.item),
      staleTime: 60_000,
    })),
  });
}

export function NeedsList({ skills, apps, permissions, missing, inTeam }: { skills: string[]; apps: string[]; permissions: keyof typeof PERMISSIONS | null; missing: number; inTeam: boolean }) {
  return (
    <span className="flex flex-wrap gap-1">
      {inTeam && <Badge tone="success">W zespole</Badge>}
      {permissions && (
        <Badge>
          <ShieldCheck className="size-3" />
          {PERMISSIONS[permissions].label}
        </Badge>
      )}
      {skills.length > 0 && (
        <Badge>
          <Sparkles className="size-3" />
          {skills.length === 1 ? '1 skill' : `${skills.length} skille`}
        </Badge>
      )}
      {apps.map((a) => (
        <Badge key={a}>
          <Plug className="size-3" />
          {a}
        </Badge>
      ))}
      {missing > 0 && <Badge tone="warning">{missing === 1 ? '1 element do instalacji' : `${missing} elementy do instalacji`}</Badge>}
    </span>
  );
}

