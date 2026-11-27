import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Copy, MoreHorizontal, Pencil, Play, Plus, ShieldCheck, Store, Trash2, Workflow } from 'lucide-react';
import type { Id, WorkflowNodeKind } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, Card, celebrate, cn, ConfirmDialog, CountBadge, Dialog, EmptyState, HiveScene, ILLUSTRATIONS, Field, Input, Menu, PageHeader, Select, Spinner, Tabs, Textarea, toast } from '@/ui';
import { useCreateWorkflow, useDecideGate, useDeleteWorkflow, useDuplicateWorkflow, usePendingApprovals, useTemplates, useWorkflows } from './api';
import { NODE_KIND_META, relativeTime } from './meta';
import { RunsList } from './RunsList';
import { StartRunDialog } from './StartRunDialog';
import type { PendingApproval, WorkflowListItem } from './types';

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
          <span key={kind} title={meta.label} className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium [&>svg]:size-3.5', meta.chip)}>
            <Icon />
            {count}
          </span>
        );
      })}
    </div>
  );
}

function WorkflowCard({ workflow, onRun }: { workflow: WorkflowListItem; onRun: () => void }) {
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const duplicate = useDuplicateWorkflow();
  const remove = useDeleteWorkflow();
  const [confirm, setConfirm] = useState(false);
  const canDelete = workflow.createdBy === user.id || hasRole('admin');
  return (
    <Card className="flex flex-col gap-3 p-4 transition-shadow hover:shadow-pop">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-warning">
          <Workflow className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <Link to="/workflows/$workflowId" params={{ workflowId: workflow.id }} className="block truncate font-semibold hover:underline">
            {workflow.name}
          </Link>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span>v{workflow.version}</span>
            {workflow.source === 'marketplace' && (
              <Badge tone="info">
                <Store className="size-3" /> Marketplace
              </Badge>
            )}
            {workflow.stats.active > 0 && <Badge tone="accent">{workflow.stats.active} aktywne</Badge>}
          </div>
        </div>
        <Menu
          align="end"
          trigger={(p) => (
            <Button {...p} variant="ghost" size="icon-sm" aria-label="Więcej akcji">
              <MoreHorizontal className="size-4" />
            </Button>
          )}
          items={[
            { label: 'Edytuj', icon: <Pencil />, onSelect: () => void navigate({ to: '/workflows/$workflowId', params: { workflowId: workflow.id } }) },
            {
              label: 'Duplikuj',
              icon: <Copy />,
              onSelect: () =>
                void duplicate.mutateAsync(workflow.id).then(
                  (wf) => toast.success('Utworzono kopię', { description: wf.name }),
                  (err: Error) => toast.error('Nie udało się zduplikować', { description: err.message }),
                ),
            },
            ...(canDelete ? [{ label: 'Usuń', icon: <Trash2 />, danger: true, onSelect: () => setConfirm(true) }] : []),
          ]}
        />
      </div>
      {workflow.description && <p className="line-clamp-2 text-sm text-muted">{workflow.description}</p>}
      <KindStrip workflow={workflow} />
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3">
        <span className="text-xs text-subtle">{workflow.stats.total ? `${workflow.stats.total} przebiegów · ostatni ${relativeTime(workflow.stats.lastRunAt)}` : 'Jeszcze nie uruchomiono'}</span>
        <Button size="sm" variant="primary" icon={<Play className="size-3.5" />} onClick={onRun}>
          Uruchom
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Usunąć workflow?"
        description={`„${workflow.name}” zostanie zarchiwizowany. Historia przebiegów zostanie zachowana.`}
        confirmLabel="Usuń"
        danger
        loading={remove.isPending}
        onConfirm={() =>
          void remove.mutateAsync(workflow.id).then(
            () => {
              setConfirm(false);
              toast.success('Usunięto workflow');
            },
            (err: Error) => toast.error('Nie udało się usunąć', { description: err.message }),
          )
        }
      />
    </Card>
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
      toast.error('Nie udało się utworzyć workflow', { description: (err as Error).message });
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Nowy workflow"
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => void submit()}>
            Utwórz i otwórz edytor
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
          <Field label="Nazwa">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="np. Feature delivery" data-autofocus />}</Field>
          <Field label="Projekt">
            {(p) => (
              <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Wszystkie projekty</option>
                {projects.map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Opis">{(p) => <Textarea {...p} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <div className="space-y-2">
          <span className="text-sm font-medium">Szablon</span>
          {templates.isLoading ? (
            <Spinner />
          ) : (
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Szablon">
              {(templates.data ?? []).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={templateId === t.id}
                  onClick={() => setTemplateId(t.id)}
                  className={cn(
                    'rounded-xl border p-3 text-left transition-colors',
                    templateId === t.id ? 'border-accent bg-accent-soft/50 ring-2 ring-accent/30' : 'border-border hover:bg-surface-2',
                  )}
                >
                  <div className="text-sm font-semibold">{t.name}</div>
                  <div className="mt-0.5 text-xs text-muted">{t.description}</div>
                  <div className="mt-2 text-[11px] text-subtle">{t.graph.nodes.length} węzłów</div>
                </button>
              ))}
            </div>
          )}
        </div>
      </form>
    </Dialog>
  );
}

function ApprovalCard({ approval }: { approval: PendingApproval }) {
  const decide = useDecideGate(approval.runId);
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-warning">
          <ShieldCheck className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{approval.title}</div>
          <div className="text-xs text-muted">
            {approval.workflowName} · {relativeTime(approval.createdAt)}
          </div>
          {approval.criteria && <p className="mt-2 whitespace-pre-wrap text-sm">{approval.criteria}</p>}
          {approval.requiredArtifacts.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {approval.requiredArtifacts.map((a) => (
                <Badge key={a}>{a}</Badge>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Link to="/workflows/runs/$runId" params={{ runId: approval.runId }} className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-sm font-medium hover:bg-surface-2">
          Otwórz przebieg
        </Link>
        <Button
          size="sm"
          variant="primary"
          loading={decide.isPending}
          onClick={() =>
            void decide.mutateAsync({ nodeId: approval.nodeId, decision: 'approve' }).then(
              () => {
                toast.success('Zatwierdzono', { description: approval.title });
                celebrate();
              },
              (err: Error) => toast.error('Nie udało się zatwierdzić', { description: err.message }),
            )
          }
        >
          Zatwierdź
        </Button>
      </div>
    </Card>
  );
}

export function WorkflowsPage() {
  const search = useSearch({ strict: false }) as { tab?: Tab; status?: string };
  const navigate = useNavigate();
  const tab: Tab = search.tab ?? 'workflows';
  const workflows = useWorkflows();
  const approvals = usePendingApprovals();
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState<WorkflowListItem | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState(search.status ?? '');
  const setTab = (t: Tab) => void navigate({ to: '/workflows', search: t === 'workflows' ? {} : { tab: t } } as never);
  const filtered = (workflows.data ?? []).filter((w) => !query || `${w.name} ${w.description}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        icon={<Workflow />}
        title="Workflow"
        description="Procesy z agentami i bramkami akceptacji"
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
            <span className="hidden sm:inline">Nowy workflow</span>
            <span className="sm:hidden">Nowy</span>
          </Button>
        }
      />
      <div className="border-b border-border bg-surface px-2 sm:px-4">
        <Tabs<Tab>
          variant="underline"
          className="border-b-0"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'workflows', label: 'Definicje' },
            { id: 'runs', label: 'Przebiegi' },
            { id: 'approvals', label: 'Do zatwierdzenia', badge: <CountBadge count={approvals.data?.length ?? 0} /> },
          ]}
        />
      </div>
      <div className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">
        {tab === 'workflows' &&
          (workflows.isLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner />
            </div>
          ) : workflows.data?.length ? (
            <div className="space-y-4">
              <Input placeholder="Szukaj workflow…" value={query} onChange={(e) => setQuery(e.target.value)} className="max-w-sm" aria-label="Szukaj workflow" />
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {filtered.map((w) => (
                  <WorkflowCard key={w.id} workflow={w} onRun={() => setRunning(w)} />
                ))}
              </div>
              {filtered.length === 0 && <p className="text-sm text-muted">Brak workflow pasujących do „{query}”.</p>}
            </div>
          ) : (
            <EmptyState
              icon={<Workflow />}
              illustration={<HiveScene />}
              title="Brak workflow"
              description="Utwórz proces z agentami, warunkami i bramkami akceptacji albo zainstaluj gotowy z Marketplace."
              action={
                <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
                  Nowy workflow
                </Button>
              }
            />
          ))}
        {tab === 'runs' && (
          <div className="space-y-4">
            <Select aria-label="Status" className="max-w-xs" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Wszystkie statusy</option>
              <option value="active">Aktywne</option>
              <option value="blocked">Czekają na decyzję</option>
              <option value="succeeded">Zakończone</option>
              <option value="failed">Błąd</option>
              <option value="cancelled">Anulowane</option>
            </Select>
            <RunsList filter={status ? { status } : {}} />
          </div>
        )}
        {tab === 'approvals' &&
          (approvals.isLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner />
            </div>
          ) : approvals.data?.length ? (
            <div className="grid gap-3 md:grid-cols-2">
              {approvals.data.map((a) => (
                <ApprovalCard key={a.id} approval={a} />
              ))}
            </div>
          ) : (
            <EmptyState illustration={ILLUSTRATIONS.bee} title="Nic do zatwierdzenia" description="Wszystkie bramki przepuszczone. Gdy przebieg dojdzie do bramki, w której zatwierdzasz, pojawi się tutaj." />
          ))}
      </div>
      <NewWorkflowDialog open={creating} onClose={() => setCreating(false)} />
      {running && <StartRunDialog open onClose={() => setRunning(null)} workflow={running} />}
    </div>
  );
}
