import { useMemo, useState } from 'react';
import { ScrollText } from 'lucide-react';
import { catalogItemResponseSchema, marketplaceInstallResultSchema, errorMessage } from '@hive/contracts';
import { api, catalogKeys, queryClient, useCatalogItems, useSession } from '@/shell';
import { Badge, Button, Dialog, ListEmpty, ListGroup, ListRow, SearchField, Spinner, toast } from '@/ui';
import { kKeys, useSaveDoc } from './api';
import type { DocSummary } from './types';
import { copiedSlugs, projectRuleFromCatalog } from './marketplace-rules';
import { knowledgeMessages } from './messages';
import { orgRulesMarketplaceMessages } from './rules-marketplace.messages';

const { t: tr } = knowledgeMessages;
const { t: to } = orgRulesMarketplaceMessages;

export type MarketplaceRulesTarget = { kind: 'project'; projectId: string; projectName: string; projectRules: DocSummary[] } | { kind: 'org' };

export function MarketplaceRulesDialog({ open, onClose, target }: { open: boolean; onClose: () => void; target: MarketplaceRulesTarget }) {
  const { org } = useSession();
  const [q, setQ] = useState('');
  const items = useCatalogItems('guideline', q.trim());
  const projectRules = target.kind === 'project' ? target.projectRules : null;
  const copied = useMemo(() => copiedSlugs(projectRules ?? []), [projectRules]);
  const save = useSaveDoc();
  const [adding, setAdding] = useState<string | null>(null);
  const forOrg = target.kind === 'org';

  const installForOrg = async (slug: string, name: string) => {
    await api.post('/api/marketplace/installations', { kind: 'guideline', slug }, marketplaceInstallResultSchema);
    await Promise.all([queryClient.invalidateQueries({ queryKey: catalogKeys.all(org.id) }), queryClient.invalidateQueries({ queryKey: [...kKeys.org(org.id), 'rules'] })]);
    toast.success(to('ruleAddedToOrganization', { title: name }));
  };

  const copyToProject = async (slug: string, projectId: string, projectName: string) => {
    const item = await queryClient.fetchQuery({
      queryKey: catalogKeys.item(org.id, 'guideline', slug),
      queryFn: () => api.get(`/api/marketplace/items/guideline/${encodeURIComponent(slug)}`, catalogItemResponseSchema).then((r) => r.item),
    });
    const doc = await save.mutateAsync(projectRuleFromCatalog(item, projectId));
    toast.success(tr('ruleAddedToProject', { title: doc.title, name: projectName }));
  };

  const add = async (slug: string, name: string) => {
    setAdding(slug);
    try {
      if (target.kind === 'org') await installForOrg(slug, name);
      else await copyToProject(slug, target.projectId, target.projectName);
    } catch (err) {
      toast.error(tr('couldNotAddRule'), { description: errorMessage(err) });
    } finally {
      setAdding(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={tr('rulesFromTheMarketplace')}
      description={target.kind === 'org' ? to('hint') : tr('rulesFromTheMarketplaceHint', { name: target.projectName })}
    >
      <div className="space-y-3">
        <SearchField value={q} onChange={setQ} placeholder={tr('searchRulesEllipsis')} label={tr('searchRules')} autoFocus />
        {items.isLoading ? (
          <Spinner className="mx-auto my-6 size-5" />
        ) : (items.data ?? []).length === 0 ? (
          <ListEmpty>{tr('noMarketplaceRules')}</ListEmpty>
        ) : (
          <ListGroup aria-label={tr('rulesFromTheMarketplace')}>
            {(items.data ?? []).map((item) => {
              const inProject = !forOrg && copied.has(item.slug.toLowerCase());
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
                        onClick={() => void add(item.slug, item.name)}
                        aria-label={forOrg ? to('addRuleToOrganization', { title: item.name }) : tr('addRuleToProject', { title: item.name })}
                      >
                        {forOrg ? to('addToOrganization') : tr('addToProject')}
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
