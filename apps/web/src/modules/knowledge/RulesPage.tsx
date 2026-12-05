import { useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Bot, Building2, ChevronDown, FolderKanban, Plus, ScrollText, Store } from 'lucide-react';
import { PickProjectState, useSession, useWsEvent, queryClient } from '@/shell';
import { Badge, Button, Collapse, EmptyState, ListEmpty, ListGroup, ListRow, Markdown, Spinner, Switch, cn, toast } from '@/ui';
import { kKeys, useRules, useSetDisabledGuidelines } from './api';
import { KNOWLEDGE_CONTENT, KnowledgeHeader, ListSection } from './components';
import { timeAgo } from './labels';
import type { DocSummary } from './types';
import { knowledgeMessages } from './messages';

const { t: tr } = knowledgeMessages;

/** /knowledge/rules: org guidelines (incl. marketplace) + project rules, merged preview for agents. */
export function RulesPage() {
  const { projects, project: current, org } = useSession();
  // D36 / PLQ-460: the rules of the top bar's project; the page has no project select of its own
  const effective = current && projects.some((p) => p.id === current.id) ? current.id : null;
  const rules = useRules(effective);
  const navigate = useNavigate();
  useWsEvent('knowledge.rules.changed', () => void queryClient.invalidateQueries({ queryKey: [...kKeys.org(org.id), 'rules'] }));

  const header = <KnowledgeHeader section="rules" title={tr('projectRules')} description={current ? tr('theRulesOfTheOrganization', { name: current.name }) : tr('theRulesOfTheOrganization2')} />;

  if (!effective) {
    return (
      <div className="flex h-full flex-col">
        {header}
        {projects.length === 0 ? (
          <EmptyState className="flex-1" icon={<FolderKanban />} title={tr('noProjects')} description={tr('createAProjectInSettings')} />
        ) : (
          <PickProjectState className="flex-1" title={tr('pickAProject')} description={tr('rulesAreSetPerProject')} />
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {rules.isLoading || !rules.data ? (
          <Spinner className="mx-auto my-10 size-5" />
        ) : (
          <div className={KNOWLEDGE_CONTENT}>
            <div className="max-w-3xl space-y-8">
              <ListSection
                title={
                  <>
                    <FolderKanban /> {tr('projectRules')}
                  </>
                }
                description={tr('specificToThisProjectThey')}
                actions={
                  rules.data.canManage && (
                    <Button
                      variant="primary"
                      icon={<Plus className="size-4" />}
                      onClick={() => void navigate({ to: '/knowledge/new', search: { scope: 'project', projectId: effective, type: 'guideline' } as never })}
                    >
                      {tr('addRule')}
                    </Button>
                  )
                }
              >
                <RuleList docs={rules.data.projectRules} empty={tr('thisProjectHasNoRules')} label={tr('projectRules')} />
              </ListSection>

              <OrgGuidelines projectId={effective} rules={rules.data.orgGuidelines} canManage={rules.data.canManage} />

              <PreviewCard text={rules.data.text} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function RuleList({ docs, empty, label }: { docs: DocSummary[]; empty: string; label: string }) {
  if (docs.length === 0) return <ListEmpty>{empty}</ListEmpty>;
  return (
    <ListGroup aria-label={label}>
      {docs.map((d) => (
        <RuleRow key={d.id} doc={d} />
      ))}
    </ListGroup>
  );
}

/** one rule as a row of a grouped list (D69): the whole row opens the rule document */
function RuleRow({ doc, trailing, muted }: { doc: DocSummary; trailing?: ReactNode; muted?: boolean }) {
  return (
    <ListRow
      to="/knowledge/doc/$docId"
      params={{ docId: doc.id }}
      className={cn(muted && 'opacity-60')}
      leading={<ScrollText className="text-muted" />}
      title={doc.title}
      titleExtra={
        doc.source === 'marketplace' && (
          <Badge>
            <Store className="size-3" /> Marketplace
          </Badge>
        )
      }
      description={
        <>
          {doc.authorName} · {timeAgo(doc.updatedAt)} · {doc.excerpt || tr('noContent')}
        </>
      }
      meta={trailing}
    />
  );
}

function OrgGuidelines({ projectId, rules, canManage }: { projectId: string; rules: (DocSummary & { enabled: boolean })[]; canManage: boolean }) {
  const setDisabled = useSetDisabledGuidelines(projectId);
  const navigate = useNavigate();
  const { hasRole } = useSession();
  const toggle = (id: string, enabled: boolean) => {
    const disabled = rules.filter((r) => (r.id === id ? !enabled : !r.enabled)).map((r) => r.id);
    setDisabled.mutate(disabled, { onError: (err) => toast.error(tr('couldNotChange'), { description: (err as Error).message }) });
  };
  return (
    <ListSection
      title={
        <>
          <Building2 /> {tr('organizationRules')}
        </>
      }
      description={tr('rulesOfTheWholeOrganization')}
      actions={
        <>
          <Button variant="outline" icon={<Store className="size-4" />} onClick={() => void navigate({ to: '/marketplace' })}>
            Marketplace
          </Button>
          {hasRole('admin') && (
            <Button variant="outline" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/knowledge/new', search: { scope: 'org', type: 'guideline' } as never })}>
              {tr('new')}
            </Button>
          )}
        </>
      }
    >
      {rules.length === 0 ? (
        <ListEmpty>{tr('noOrganizationRulesInstallRules')}</ListEmpty>
      ) : (
        <ListGroup aria-label={tr('organizationRules')}>
          {rules.map((r) => (
            <RuleRow
              key={r.id}
              doc={r}
              muted={!r.enabled}
              trailing={
                <label className="flex items-center gap-2 text-xs text-muted">
                  <span className="hidden sm:inline">{r.enabled ? tr('on') : tr('off')}</span>
                  <Switch checked={r.enabled} onChange={(v) => toggle(r.id, v)} disabled={!canManage || setDisabled.isPending} label={tr('theRuleInTheProject', { title: r.title })} />
                </label>
              }
            />
          ))}
        </ListGroup>
      )}
    </ListSection>
  );
}

function PreviewCard({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    // a folding well, not a card (D69): the heading row is the toggle, the merged text opens under a hairline
    <section className="overflow-hidden rounded-xl bg-fill">
      <button
        type="button"
        className="flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <Bot className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{tr('whatAgentsSee')}</span>
          <span className="block text-xs text-muted">{tr('theCombinedRulesAddedTo')}</span>
        </span>
        <ChevronDown className={cn('size-4 shrink-0 text-muted transition-transform duration-(--motion-layout) motion-reduce:transition-none', open && 'rotate-180')} />
      </button>
      <Collapse open={open}>
        <div className="border-t border-border-faint p-4">{text ? <Markdown>{text}</Markdown> : <p className="text-sm text-muted">{tr('noRulesAgentsGetNo')}</p>}</div>
      </Collapse>
    </section>
  );
}
