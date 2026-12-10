import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { knowledgeSearchResponseSchema } from '@hive/contracts';
import { api, GROUP, markdownToPlain, useSession, type PaletteItem, type PaletteSource, type PaletteSourceInput, type PaletteSourceResult } from '@/shell';

function useDocSearchItems({ query, remote }: PaletteSourceInput): PaletteSourceResult {
  const { org } = useSession();
  const docs = useQuery({
    queryKey: ['palette', 'docs', org.id, query],
    queryFn: () => api.get('/api/knowledge/search', knowledgeSearchResponseSchema, { query: { q: query, limit: 6 } }).then((r) => r.hits),
    enabled: remote,
    staleTime: 15_000,
  });
  const items = useMemo<PaletteItem[]>(
    () =>
      (remote ? (docs.data ?? []) : []).map((h) => ({
        key: `doc:${h.doc.id}`,
        kind: 'doc',
        label: h.doc.title,
        hint: markdownToPlain(h.snippet).slice(0, 80) || undefined,
        keywords: h.doc.tags,
        group: GROUP.docs,
        to: `/knowledge/doc/${h.doc.id}`,
        icon: FileText,
        serverRanked: true,
      })),
    [remote, docs.data],
  );
  return { items, searching: remote && docs.isFetching };
}

export const knowledgePaletteSources: PaletteSource[] = [{ id: 'knowledge.search', useItems: useDocSearchItems }];
