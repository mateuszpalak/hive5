import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronRight, FolderKanban, Plus, ScrollText, Store } from 'lucide-react';
import { PickProjectState, TopBarSlot, useSession, useWsEvent, queryClient } from '@/shell';
import { Badge, Button, Collapse, EmptyState, ListEmpty, Markdown, Select, Spinner, Switch, cn, toast } from '@/ui';
import { kKeys, useRules, useSetDisabledGuidelines } from './api';
import { timeAgo } from './labels';
import type { DocSummary } from './types';
import { knowledgeMessages } from './messages';
import { MarketplaceRulesDialog } from './MarketplaceRulesDialog';
import { copiedSlugs } from './marketplace-rules';
import { KnowledgeTabPage, TabSection } from './TabPage';
import { tabsMessages } from './tabs.messages';

const { t: tr } = knowledgeMessages;
const { t: tt } = tabsMessages;

function ProjectPicker({ value, onChange, className }: { value: string | null; onChange: (id: string) => void; className?: string }) {
  const { projects } = useSession();
  if (projects.length === 0) return null;
  return (
    <Select aria-label={tr('project')} value={value ?? ''} onChange={(e) => onChange(e.target.value)} className={cn('w-auto max-w-56', className)}>
      {!value && <option value="">{tr('pickAProject')}</option>}
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {tr('project2', { name: p.name })}
        </option>
      ))}
    </Select>
  );
}

export function RulesPage() {
  const { projects, project: current, org } = useSession();
  const [picked, setPicked] = useState<string | null>(null);
  const effective = [picked, current?.id].find((id): id is string => !!id && projects.some((p) => p.id === id)) ?? null;
  const project = projects.find((p) => p.id === effective) ?? null;
  const rules = useRules(effective);
  const navigate = useNavigate();
  const [picking, setPicking] = useState(false);
  useWsEvent('knowledge.rules.changed', () => void queryClient.invalidateQueries({ queryKey: [...kKeys.org(org.id), 'rules'] }));

  const picker = (
    <>
      <TopBarSlot name="actions">
        <ProjectPicker value={effective} onChange={setPicked} />
      </TopBarSlot>
      <ProjectPicker value={effective} onChange={setPicked} className="md:hidden" />
    </>
  );

  return (
    <KnowledgeTabPage section="rules" title={tr('projectRules')} description={project ? tr('theRulesOfTheOrganization', { name: project.name }) : tr('theRulesOfTheOrganization2')} aside={picker}>
      {!effective ? (
        projects.length === 0 ? (
          <EmptyState icon={<FolderKanban />} title={tr('noProjects')} description={tr('createAProjectInSettings')} />
        ) : (
          <PickProjectState title={tr('pickAProject')} description={tr('rulesAreSetPerProject')} />
        )
      ) : rules.isLoading || !rules.data ? (
        <Spinner className="mx-auto my-10 size-5" />
      ) : (
        <>
          <TabSection
            title={tr('projectRules')}
            description={tr('specificToThisProjectThey')}
            actions={
              rules.data.canManage && (
                <RuleActions
                  onMarketplace={() => setPicking(true)}
                  onNew={() => void navigate({ to: '/knowledge/new', search: { scope: 'project', projectId: effective, type: 'guideline' } as never })}
                />
              )
            }
          >
            <RuleList docs={rules.data.projectRules} empty={tr('thisProjectHasNoRules')} label={tr('projectRules')} />
          </TabSection>

          <OrgGuidelines projectId={effective} projectName={project?.name ?? ''} rules={rules.data.orgGuidelines} canManage={rules.data.canManage} />

          <AgentsSee text={rules.data.text} />
          {rules.data.canManage && project && (
            <MarketplaceRulesDialog
              open={picking}
              onClose={() => setPicking(false)}
              target={{ kind: 'project', projectId: effective, projectName: project.name, projectRules: rules.data.projectRules }}
            />
          )}
        </>
      )}
    </KnowledgeTabPage>
  );
}

export function RuleActions({ onMarketplace, onNew }: { onMarketplace: () => void; onNew?: () => void }) {
  return (
    <>
      <Button variant="ghost" icon={<Store className="size-4" />} onClick={onMarketplace}>
        {tr('marketplace')}
      </Button>
      {onNew && (
        <Button variant="secondary" icon={<Plus className="size-4" />} onClick={onNew}>
          {tr('new')}
        </Button>
      )}
    </>
  );
}

function RuleList({ docs, empty, label }: { docs: DocSummary[]; empty: string; label: string }) {
  if (docs.length === 0) return <ListEmpty className="mt-2">{empty}</ListEmpty>;
  return (
    <ul role="list" aria-label={label}>
      {docs.map((d) => (
        <RuleRow key={d.id} doc={d} />
      ))}
    </ul>
  );
}

function RuleRow({ doc, trailing, muted }: { doc: DocSummary; trailing?: ReactNode; muted?: boolean }) {
  return (
    <li className="relative flex min-h-14 items-center gap-3 border-b border-line py-2 transition-colors hover:bg-selected/50">
      <span className={cn('grid size-7 shrink-0 place-items-center rounded-[7px] bg-raised text-muted', muted && 'opacity-60')} aria-hidden>
        <ScrollText className="size-3.5" />
      </span>
      <span className={cn('min-w-0 flex-1 leading-snug', muted && 'opacity-60')}>
        <span className="flex min-w-0 items-center gap-2">
          <Link
            to="/knowledge/doc/$docId"
            params={{ docId: doc.id }}
            className="truncate font-medium text-ink after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {doc.title}
          </Link>
          {(doc.source === 'marketplace' || copiedSlugs([doc]).size > 0) && (
            <Badge tone="tag" className="shrink-0">
              <Store className="size-3" aria-hidden /> {tr('marketplace')}
            </Badge>
          )}
        </span>
        <span className="block truncate text-small text-muted">
          {doc.authorName} · {timeAgo(doc.updatedAt)} · {doc.excerpt || tr('noContent')}
        </span>
      </span>
      {trailing && <span className="relative z-10 shrink-0">{trailing}</span>}
    </li>
  );
}

function OrgGuidelines({ projectId, projectName, rules, canManage }: { projectId: string; projectName: string; rules: (DocSummary & { enabled: boolean })[]; canManage: boolean }) {
  const setDisabled = useSetDisabledGuidelines(projectId);
  const navigate = useNavigate();
  const { hasRole } = useSession();
  const [picking, setPicking] = useState(false);
  const isAdmin = hasRole('admin');
  const toggle = (id: string, enabled: boolean) => {
    const disabled = rules.filter((r) => (r.id === id ? !enabled : !r.enabled)).map((r) => r.id);
    setDisabled.mutate(disabled, { onError: (err) => toast.error(tr('couldNotChange'), { description: (err as Error).message }) });
  };
  return (
    <TabSection
      title={tr('organizationRules')}
      description={tr('rulesOfTheWholeOrganization')}
      actions={isAdmin && <RuleActions onMarketplace={() => setPicking(true)} onNew={() => void navigate({ to: '/knowledge/new', search: { scope: 'org', type: 'guideline' } as never })} />}
    >
      {rules.length === 0 ? (
        <ListEmpty
          className="mt-2"
          action={
            <Button variant="ghost" icon={<Store className="size-4" />} onClick={() => void navigate({ to: '/marketplace', search: { tab: 'guideline' } as never })}>
              {tr('marketplace')}
            </Button>
          }
        >
          {tr('noOrganizationRulesInstallRules')}
        </ListEmpty>
      ) : (
        <ul role="list" aria-label={tr('organizationRules')}>
          {rules.map((r) => (
            <RuleRow
              key={r.id}
              doc={r}
              muted={!r.enabled}
              trailing={
                <label className="flex items-center gap-2 text-small text-muted">
                  <span className="hidden sm:inline">{r.enabled ? tt('onIn', { name: projectName }) : tt('offIn', { name: projectName })}</span>
                  <Switch size="sm" checked={r.enabled} onChange={(v) => toggle(r.id, v)} disabled={!canManage || setDisabled.isPending} label={tr('theRuleInTheProject', { title: r.title })} />
                </label>
              }
            />
          ))}
        </ul>
      )}
      {isAdmin && <MarketplaceRulesDialog open={picking} onClose={() => setPicking(false)} target={{ kind: 'org' }} />}
    </TabSection>
  );
}

function AgentsSee({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button
        type="button"
        className="flex items-center gap-1.5 rounded-sm text-sm text-muted transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={tr('theCombinedRulesAddedTo')}
      >
        <ChevronRight className={cn('size-3.5 transition-transform duration-(--motion-layout) motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
        {tr('whatAgentsSee')}
      </button>
      <Collapse open={open}>
        <div className="mt-2 rounded-xl border border-line p-4">
          <p className="mb-3 text-small text-muted">{tr('theCombinedRulesAddedTo')}</p>
          {text ? <Markdown>{text}</Markdown> : <p className="text-sm text-muted">{tr('noRulesAgentsGetNo')}</p>}
        </div>
      </Collapse>
    </section>
  );
}
