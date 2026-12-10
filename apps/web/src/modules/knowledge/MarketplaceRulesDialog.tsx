import { useMemo, useState } from 'react';
import { ScrollText } from 'lucide-react';
import type { CatalogItemDetail } from '@hive/contracts';
import { api, catalogKeys, queryClient, useCatalogItems, useSession } from '@/shell';
import { Badge, Button, Dialog, ListEmpty, ListGroup, ListRow, SearchField, Spinner, toast } from '@/ui';
import { useSaveDoc } from './api';
import type { DocSummary } from './types';
import { copiedSlugs, projectRuleFromCatalog } from './marketplace-rules';
import { knowledgeMessages } from './messages';

const { t: tr } = knowledgeMessages;

/**
 * PLQ-634: rules from the marketplace for one project. The marketplace installs for the whole org;
 * for a project the rule's text is added as a project rule (a copy, editable, not updated by the
 * marketplace). Rules the org already has are marked: they are switched on or off per project below.
 */
export function MarketplaceRulesDialog({
  open,
  onClose,
  projectId,
  projectName,
  projectRules,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectName: string;
  projectRules: DocSummary[];
}) {
  const { org } = useSession();
  const [q, setQ] = useState('');
  const items = useCatalogItems('guideline', q.trim());
  const copied = useMemo(() => copiedSlugs(projectRules), [projectRules]);
  const save = useSaveDoc();
  const [adding, setAdding] = useState<string | null>(null);

  const add = async (slug: string) => {
    setAdding(slug);
    try {
      const item = await queryClient.fetchQuery({
        queryKey: catalogKeys.item(org.id, 'guideline', slug),
        queryFn: () => api.get<{ item: CatalogItemDetail }>(`/api/marketplace/items/guideline/${encodeURIComponent(slug)}`).then((r) => r.item),
      });
      const doc = await save.mutateAsync(projectRuleFromCatalog(item, projectId));
      toast.success(tr('ruleAddedToProject', { title: doc.title, name: projectName }));
    } catch (err) {
      toast.error(tr('couldNotAddRule'), { description: (err as Error).message });
    } finally {
      setAdding(null);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} size="lg" title={tr('rulesFromTheMarketplace')} description={tr('rulesFromTheMarketplaceHint', { name: projectName })}>
      <div className="space-y-3">
        <SearchField value={q} onChange={setQ} placeholder={tr('searchRulesEllipsis')} label={tr('searchRules')} autoFocus />
        {items.isLoading ? (
          <Spinner className="mx-auto my-6 size-5" />
        ) : (items.data ?? []).length === 0 ? (
          <ListEmpty>{tr('noMarketplaceRules')}</ListEmpty>
        ) : (
          <ListGroup aria-label={tr('rulesFromTheMarketplace')}>
            {(items.data ?? []).map((item) => {
              const inProject = copied.has(item.slug.toLowerCase());
              const inOrg = item.installed !== null;
              return (
                <ListRow
                  key={item.slug}
                  leading={<ScrollText className="text-muted" />}
                  title={item.name}
                  description={item.description}
                  meta={
                    inProject ? (
                      <Badge>{tr('inThisProject')}</Badge>
                    ) : inOrg ? (
                      <Badge>{tr('organizationRule')}</Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        loading={adding === item.slug}
                        disabled={adding !== null}
                        onClick={() => void add(item.slug)}
                        aria-label={tr('addRuleToProject', { title: item.name })}
                      >
                        {tr('addToProject')}
                      </Button>
                    )
                  }
                />
              );
            })}
          </ListGroup>
        )}
      </div>
    </Dialog>
  );
}
