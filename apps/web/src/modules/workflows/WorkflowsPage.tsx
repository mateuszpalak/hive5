import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowRight, CircleDashed, History, ListChecks, Copy, MoreHorizontal, Pencil, Play, Plus, ShieldCheck, Store, Trash2, Workflow } from 'lucide-react';
import type { Id, WorkflowNodeKind } from '@hive/contracts';
import { ProjectScopeSelect, useProjectScope, useSession } from '@/shell';
import {
  Badge,
  Button,
  cn,
  ConfirmDialog,
  Dialog,
  EmptyState,
  HiveScene,
  Field,
  Input,
  ListEmpty,
  ListGroup,
  ListRow,
  Menu,
  NavTabs,
  PageHeader,
  SectionToolbar,
  Select,
  Spinner,
  Textarea,
  toast,
} from '@/ui';
import { useCatalog, useCreateWorkflow, useDeleteWorkflow, useDuplicateWorkflow, usePendingApprovals, useTemplates, useWorkflows } from './api';
import { DescribeWorkflowButton } from './DescribeWorkflowDialog';
import { gateSummary } from './gate-decision';
import { GateHelp } from './GateDecision';
import { NODE_KIND_META, relativeTime } from './meta';
import { RunsList } from './RunsList';
import { StartRunDialog } from './StartRunDialog';
import type { PendingApproval, WorkflowListItem } from './types';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

type Tab = 'workflows' | 'runs' | 'approvals';

export function validateWorkflowsSearch(search: Record<string, unknown>): { tab?: Tab; status?: string } {
  const tab = search['tab'];
  const status = search['status'];
  return {
    ...(tab === 'runs' || tab === 'approvals' || tab === 'workflows' ? { tab } : {}),
    ...(typeof status === 'string' ? { status } : {}),
  };
}

function KindStrip({ workflow }: { workflow: WorkflowListItem }) {
  const counts = new Map<WorkflowNodeKind, number>();
  for (const n of workflow.graph.nodes) if (n.kind !== 'start' && n.kind !== 'end') counts.set(n.kind, (counts.get(n.kind) ?? 0) + 1);
  return (
    <div className="flex flex-wrap gap-1.5">
      {[...counts.entries()].map(([kind, count]) => {
        const meta = NODE_KIND_META[kind];
        const Icon = meta.icon;
        return (
          <Badge key={kind} title={meta.label}>
            <Icon />
            {count}
          </Badge>
        );
      })}
    </div>
  );
}

/** A workflow definition as a row of the grouped list (D69): the whole row opens the editor, "Run" stays visible, "…" reveals on hover. */
function WorkflowRow({ workflow, onRun }: { workflow: WorkflowListItem; onRun: () => void }) {
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const duplicate = useDuplicateWorkflow();
  const remove = useDeleteWorkflow();
  const [confirm, setConfirm] = useState(false);
  const canDelete = workflow.createdBy === user.id || hasRole('admin');
  const runs = workflow.stats.total ? tr('runsLast', { runs: tr('runsCount', { count: workflow.stats.total }), last: relativeTime(workflow.stats.lastRunAt) }) : tr('notRunYet');
  return (
    <ListRow
      to="/workflows/$workflowId"
      params={{ workflowId: workflow.id }}
      leading={
        <span className="card-quiet-icon">
          <Workflow className="size-4" aria-hidden />
        </span>
      }
      title={workflow.name}
      titleExtra={
        <>
          <span className="max-sm:hidden">v{workflow.version}</span>
          {workflow.source === 'marketplace' && (
            <Badge className="max-sm:hidden">
              <Store className="size-3" /> Marketplace
            </Badge>
          )}
          {workflow.stats.active > 0 && (
            <Badge tone="info" className="max-sm:hidden">
              {tr('activeCount', { count: workflow.stats.active })}
            </Badge>
          )}
        </>
      }
      description={
        <>
          {runs}
          {workflow.description && <> · {workflow.description}</>}
        </>
      }
      meta={
        <>
          <span className="hidden lg:flex">
            <KindStrip workflow={workflow} />
          </span>
          <Button size="sm" variant="primary" icon={<Play className="size-3.5" />} onClick={onRun}>
            {tr('run2')}
          </Button>
        </>
      }
      actions={
        <>
          <Menu
            align="end"
            trigger={(p) => (
              <Button {...p} variant="ghost" size="icon-sm" aria-label={tr('moreActions')}>
                <MoreHorizontal className="size-4" />
              </Button>
            )}
            items={[
              { label: tr('edit'), icon: <Pencil />, onSelect: () => void navigate({ to: '/workflows/$workflowId', params: { workflowId: workflow.id } }) },
              {
                label: tr('duplicate'),
                icon: <Copy />,
                onSelect: () =>
                  void duplicate.mutateAsync(workflow.id).then(
                    (wf) => toast.success(tr('copyCreated'), { description: wf.name }),
                    (err: Error) => toast.error(tr('couldNotDuplicate'), { description: err.message }),
                  ),
              },
              ...(canDelete ? [{ label: tr('delete'), icon: <Trash2 />, danger: true, onSelect: () => setConfirm(true) }] : []),
            ]}
          />
          <ConfirmDialog
            open={confirm}
            onClose={() => setConfirm(false)}
            title={tr('deleteTheWorkflow')}
            description={tr('willBeArchivedTheRun', { name: workflow.name })}
            confirmLabel={tr('delete')}
            danger
            loading={remove.isPending}
            onConfirm={() =>
              void remove.mutateAsync(workflow.id).then(
                () => {
                  setConfirm(false);
                  toast.success(tr('workflowDeleted'));
                },
                (err: Error) => toast.error(tr('couldNotDelete'), { description: err.message }),
              )
            }
          />
        </>
      }
    />
  );
}

function NewWorkflowDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { projects, project } = useSession();
  const templates = useTemplates();
  const create = useCreateWorkflow();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [templateId, setTemplateId] = useState('agent-approval');
  const [projectId, setProjectId] = useState<Id | ''>(project?.id ?? '');
  const submit = async () => {
    if (!name.trim()) return;
    try {
      const wf = await create.mutateAsync({ name: name.trim(), description, templateId, projectId: projectId || null });
      onClose();
      setName('');
      setDescription('');
      void navigate({ to: '/workflows/$workflowId', params: { workflowId: wf.id } });
    } catch (err) {
      toast.error(tr('couldNotCreateTheWorkflow'), { description: (err as Error).message });
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('newWorkflow')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => void submit()}>
            {tr('createAndOpenTheEditor')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tr('name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('eGFeatureDelivery')} data-autofocus />}</Field>
          <Field label={tr('project')}>
            {(p) => (
              <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{tr('allProjects')}</option>
                {projects.map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label={tr('description')}>{(p) => <Textarea {...p} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <div className="space-y-2">
          <span className="text-sm font-medium">{tr('template')}</span>
          {templates.isLoading ? (
            <Spinner />
          ) : (
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={tr('template')}>
              {(templates.data ?? []).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={templateId === t.id}
                  onClick={() => setTemplateId(t.id)}
                  className={cn(
                    'rounded-xl border bg-surface p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    templateId === t.id ? 'border-accent ring-1 ring-accent' : 'border-border-faint hover:border-border hover:bg-hover',
                  )}
                >
                  <div className="text-sm font-semibold">{t.name}</div>
                  <div className="mt-0.5 text-xs text-muted">{t.description}</div>
                  <div className="mt-2 text-[11px] text-subtle">{tr('nodes', { count: t.graph.nodes.length })}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/**
 * A gate waiting for me: a summary only. Deciding happens on the run page's gate card, where
 * the rules card, checklist, artifacts, comment and reject live (one shared decision UI), so the
 * list can never approve past the gate's guardrails.
 */
export function ApprovalCard({ approval, memberName, viewerId }: { approval: PendingApproval; memberName: (id: string) => string; viewerId?: string }) {
  const { progress, waiting } = gateSummary(approval, memberName, viewerId);
  const satisfied = approval.card?.satisfied === true;
  // the approvers rule is the "waiting for" line; list what else is still open
  const missing = approval.card ? approval.card.requirements.filter((r) => r.state !== 'met' && r.id !== 'approvers') : [];
  // a row of the "To approve" grouped list (D69): the summary on the left, "Open and decide" on the right
  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start" data-testid="approval-card">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-waiting-soft text-waiting-ink max-sm:hidden">
        <ShieldCheck className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div>
          <div className="text-sm font-medium">{approval.title}</div>
          <div className="text-xs text-muted">
            {approval.workflowName} · {relativeTime(approval.createdAt)}
          </div>
        </div>
        {(progress || waiting) && (
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
            {progress && <span className={cn('font-medium', satisfied ? 'text-success' : 'text-fg')}>{progress}</span>}
            {progress && waiting && (
              <span className="text-subtle" aria-hidden>
                ·
              </span>
            )}
            {waiting && <span className="text-muted">{waiting}</span>}
          </p>
        )}
        {missing.length > 0 && (
          <ul className="space-y-1 text-sm text-muted">
            {missing.slice(0, 3).map((r) => (
              <li key={r.id} className="flex items-start gap-1.5">
                <CircleDashed className={cn('mt-0.5 size-3.5 shrink-0', r.state === 'failed' ? 'text-danger' : 'text-warning')} aria-hidden />
                <span className="min-w-0">{r.kind === 'criteria' ? tr('criterion', { label: r.label }) : r.label}</span>
              </li>
            ))}
            {missing.length > 3 && <li className="pl-5 text-xs text-subtle">{tr('moreOnCard', { count: missing.length - 3 })}</li>}
          </ul>
        )}
        {!approval.card && approval.criteria && <p className="line-clamp-3 whitespace-pre-wrap text-sm text-muted">{approval.criteria}</p>}
      </div>
      <Link
        to="/workflows/runs/$runId"
        params={{ runId: approval.runId }}
        search={{ gate: approval.nodeId } as never}
        className="btn-felt inline-flex h-control-md shrink-0 items-center justify-center gap-1.5 self-start rounded-lg px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-sm:self-stretch"
      >
        {tr('openAndDecide')}
        <ArrowRight className="size-3.5" aria-hidden />
      </Link>
    </li>
  );
}

export function WorkflowsPage() {
  const search = useSearch({ strict: false }) as { tab?: Tab; status?: string };
  const tab: Tab = search.tab === 'runs' || search.tab === 'approvals' ? search.tab : 'workflows';
  const workflows = useWorkflows();
  const { user } = useSession();
  const approvals = usePendingApprovals();
  const catalog = useCatalog();
  const memberName = (id: string) => catalog.data?.members.find((m) => m.id === id)?.name ?? tr('user');
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState<WorkflowListItem | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState(search.status ?? '');
  // PLQ-609: both tabs follow the current project; a workflow without a project belongs to every project
  const scope = useProjectScope();
  const filtered = (workflows.data ?? [])
    .filter((w) => scope.matches(w.projectId, { withUnscoped: true }))
    .filter((w) => !query || `${w.name} ${w.description}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        title={tr('page.title')}
        description={tr('processesWithAgentsAndApproval')}
        actions={
          <div className="flex items-center gap-2">
            <DescribeWorkflowButton />
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
              <span className="hidden sm:inline">{tr('newWorkflow')}</span>
              <span className="sm:hidden">{tr('new')}</span>
            </Button>
          </div>
        }
      />
      <NavTabs<Tab>
        label={tr('nav')}
        value={tab}
        items={[
          { id: 'workflows', label: tr('definitions'), icon: <Workflow />, to: '/workflows' },
          { id: 'runs', label: tr('runs'), icon: <History />, to: '/workflows', search: { tab: 'runs' } },
          { id: 'approvals', label: tr('toApprove'), icon: <ListChecks />, to: '/workflows', search: { tab: 'approvals' }, count: approvals.data?.length ?? 0 },
        ]}
      />
      {tab === 'workflows' && !!workflows.data?.length && (
        <SectionToolbar search={{ value: query, onChange: setQuery, placeholder: tr('searchWorkflows'), label: tr('searchWorkflows2') }} filters={<ProjectScopeSelect state={scope} />} />
      )}
      {tab === 'runs' && (
        <SectionToolbar
          filters={
            <>
              <ProjectScopeSelect state={scope} />
              <Select aria-label={tr('filterStatus')} data-filter-active={!!status || undefined} className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">{tr('allStatuses')}</option>
                <option value="active">{tr('active')}</option>
                <option value="blocked">{tr('waitingForADecision3')}</option>
                <option value="succeeded">{tr('finished')}</option>
                <option value="failed">{tr('error')}</option>
                <option value="cancelled">{tr('cancelled')}</option>
              </Select>
            </>
          }
        />
      )}
      <div className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">
        {tab === 'workflows' &&
          (workflows.isLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner />
            </div>
          ) : workflows.data?.length ? (
            filtered.length ? (
              <ListGroup aria-label={tr('definitions')}>
                {filtered.map((w) => (
                  <WorkflowRow key={w.id} workflow={w} onRun={() => setRunning(w)} />
                ))}
              </ListGroup>
            ) : (
              <ListEmpty>{query ? tr('noWorkflowsMatch', { query }) : tr('noWorkflowsInScope')}</ListEmpty>
            )
          ) : (
            <EmptyState
              icon={<Workflow />}
              illustration={<HiveScene />}
              title={tr('noWorkflows')}
              description={tr('createAProcessWithAgents')}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <DescribeWorkflowButton variant="outline" />
                  <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
                    {tr('newWorkflow')}
                  </Button>
                </div>
              }
            />
          ))}
        {tab === 'runs' && (
          <div className="space-y-4">
            <RunsList filter={{ ...(status ? { status } : {}), ...(scope.query ? { projectId: scope.query } : {}) }} />
          </div>
        )}
        {tab === 'approvals' &&
          (approvals.isLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner />
            </div>
          ) : approvals.data?.length ? (
            <div className="space-y-4">
              <GateHelp />
              <ListGroup aria-label={tr('toApprove')}>
                {approvals.data.map((a) => (
                  <ApprovalCard key={a.id} approval={a} memberName={memberName} viewerId={user.id} />
                ))}
              </ListGroup>
            </div>
          ) : (
            <ListEmpty>{tr('everyGatePassedWhenA')}</ListEmpty>
          ))}
      </div>
      <NewWorkflowDialog open={creating} onClose={() => setCreating(false)} />
      {running && <StartRunDialog open onClose={() => setRunning(null)} workflow={running} />}
    </div>
  );
}
