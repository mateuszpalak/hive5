import { useQueries } from '@tanstack/react-query';
import { Plug, ShieldCheck, Sparkles } from 'lucide-react';
import { api, catalogKeys, useSession } from '@/shell';
import { Badge } from '@/ui';
import type { CatalogItemDetail, CatalogItemView } from '@hive/contracts';
import { PERMISSIONS } from './format';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

/** Details of every agent template (role, needs) — the same cache entries as the marketplace item page. */
export function useTemplateDetails(items: CatalogItemView[]) {
  const { org } = useSession();
  return useQueries({
    queries: items.map((i) => ({
      queryKey: catalogKeys.item(org.id, 'agent', i.slug),
      queryFn: () => api.get<{ item: CatalogItemDetail }>(`/api/marketplace/items/agent/${i.slug}`).then((r) => r.item),
      staleTime: 60_000,
    })),
  });
}

export function NeedsList({ skills, apps, permissions, missing, inTeam }: { skills: string[]; apps: string[]; permissions: keyof typeof PERMISSIONS | null; missing: number; inTeam: boolean }) {
  return (
    <span className="flex flex-wrap gap-1">
      {inTeam && <Badge tone="success">{t('template.inTeam')}</Badge>}
      {permissions && (
        <Badge>
          <ShieldCheck className="size-3" />
          {PERMISSIONS[permissions].label}
        </Badge>
      )}
      {skills.length > 0 && (
        <Badge>
          <Sparkles className="size-3" />
          {t('template.skills', { count: skills.length })}
        </Badge>
      )}
      {apps.map((a) => (
        <Badge key={a}>
          <Plug className="size-3" />
          {a}
        </Badge>
      ))}
      {missing > 0 && <Badge tone="warning">{t('template.missing', { count: missing })}</Badge>}
    </span>
  );
}
