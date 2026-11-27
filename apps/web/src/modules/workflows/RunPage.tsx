import '@xyflow/react/dist/style.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { Background, BackgroundVariant, Controls, ReactFlow, ReactFlowProvider, useNodesState } from '@xyflow/react';
import { ArrowLeft, Ban, CheckCircle2, ClipboardCheck, ExternalLink, FileText, Pencil, Plus, RotateCcw, SearchCheck, ShieldCheck, XCircle } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { HandoffButton, useSession } from '@/shell';
import { Badge, Button, Card, celebrate, cn, ConfirmDialog, Dialog, EmptyState, Field, FullPageSpinner, Input, Markdown, Tabs, Textarea, toast } from '@/ui';
import { useAddArtifact, useCancelRun, useCatalog, useCompleteHumanTask, useDecideGate, useRefreshGate, useRetryRun, useReviewStep, useRunDetail, useSetGateCriterion } from './api';
import { approveBlockReason, AUTHORITY_TEXT, hasCiRequirement, provenanceView } from './gate-logic';
import { AgentOpinions, GateRulesCard } from './GateRulesCard';
import { defaultEdgeOptions, edgeTypes } from './FlowEdge';
import { nodeTypes } from './FlowNode';
import { graphToFlow, latestSteps, type HiveFlowNode } from './graph-utils';
import { formatDateTime, formatDuration, NODE_KIND_META, STEP_STATUS_META } from './meta';
import { RunStatusBadge } from './RunsList';
import type { Approval, Artifact, Catalog, RunDetail, RunStep } from './types';

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  const q = useRunDetail(runId);
  const catalog = useCatalog();
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) {
    return <EmptyState title="Nie znaleziono przebiegu" description={(q.error as Error | null)?.message} action={<Link to="/workflows" search={{ tab: 'runs' } as never} className="text-sm underline">Wróć do przebiegów</Link>} />;
  }
  return (
    <ReactFlowProvider>
      <RunView detail={q.data} catalog={catalog.data} />
    </ReactFlowProvider>
  );
}

function pickFocus(detail: RunDetail): string | null {
  const latest = latestSteps(detail.run.steps);
  const order: RunStep['status'][] = ['needs_review', 'blocked', 'failed', 'running'];
  for (const st of order) {
    const s = Object.values(latest).find((x) => x.status === st);
    if (s) return s.nodeId;
  }
  return null;
}

function RunView({ detail, catalog }: { detail: RunDetail; catalog: Catalog | undefined }) {
  const { run, graph } = detail;
  const latest = useMemo(() => latestSteps(run.steps), [run.steps]);
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of catalog?.agents ?? []) {
      m.set(a.id, a.name);
      m.set(a.slug, a.name);
    }
    for (const r of catalog?.remoteAgents ?? []) {
      m.set(`a2a:${r.slug}`, r.name);
      m.set(`a2a:${r.id}`, r.name);
    }
    return m;
  }, [catalog]);
  const computed = useMemo(() => graphToFlow(graph, { steps: latest, edgeStates: run.edgeStates, agentNames: names }), [graph, latest, run.edgeStates, names]);
  const [selected, setSelected] = useState<string | null>(() => pickFocus(detail));
  const [nodes, setNodes, onNodesChange] = useNodesState<HiveFlowNode>(computed.nodes);
  useEffect(() => {
    setNodes((prev) => computed.nodes.map((n) => ({ ...n, selected: n.id === selected, ...(prev.find((p) => p.id === n.id)?.measured ? { measured: prev.find((p) => p.id === n.id)!.measured! } : {}) })));
  }, [computed, selected, setNodes]);
  // follow the run: focus the node that needs attention when nothing is selected
  const lastFocus = useRef<string | null>(null);
  useEffect(() => {
    const f = pickFocus(detail);
    if (f && f !== lastFocus.current && (!selected || latest[selected]?.status === 'succeeded')) setSelected(f);
    lastFocus.current = f;
  }, [detail]); // eslint-disable-line react-hooks/exhaustive-deps

  const cancel = useCancelRun(run.id);
  const retry = useRetryRun(run.id);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const active = run.status === 'running' || run.status === 'blocked' || run.status === 'pending';
  const task = run.context['task'] as { title?: string; number?: number } | undefined;
  const pending = detail.approvals.filter((a) => a.status === 'pending');
  const toReview = Object.values(latest).filter((st) => st.status === 'needs_review');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-3 py-2.5 sm:px-4">
        <Link to="/workflows" search={{ tab: 'runs' } as never} className="grid size-9 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg" aria-label="Wróć do przebiegów">
          <ArrowLeft className="size-4" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-base font-semibold">{run.workflowName}</h1>
            <RunStatusBadge status={run.status} />
            <Badge>v{run.workflowVersion}</Badge>
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted">
            <span>start: {formatDateTime(run.startedAt)}</span>
            <span>czas: {formatDuration(run.startedAt, run.finishedAt)}</span>
            <ProvenanceInline run={run} catalog={catalog} />
            {task?.title && (
              <span className="truncate">
                zadanie: {task.number ? `#${task.number} ` : ''}
                {task.title}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {detail.workflow && (
            <Link to="/workflows/$workflowId" params={{ workflowId: detail.workflow.id }} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted hover:bg-surface-2 hover:text-fg">
              <Pencil className="size-3.5" />
              <span className="hidden sm:inline">Edytuj workflow</span>
            </Link>
          )}
          {active && (
            <Button size="sm" variant="outline" icon={<Ban className="size-4" />} onClick={() => setConfirmCancel(true)}>
              Anuluj
            </Button>
          )}
          {(run.status === 'failed' || run.status === 'cancelled') && (
            <Button
              size="sm"
              variant="primary"
              icon={<RotateCcw className="size-4" />}
              loading={retry.isPending}
              onClick={() => void retry.mutateAsync({}).catch((err: Error) => toast.error('Nie udało się ponowić', { description: err.message }))}
            >
              Ponów
            </Button>
          )}
        </div>
      </div>
      {run.error && (
        <div className="flex items-start gap-2 border-b border-border bg-danger-soft px-4 py-2 text-sm text-danger">
          <XCircle className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{run.error}</span>
        </div>
      )}
      {pending.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-accent-soft px-4 py-2 text-sm">
          <ShieldCheck className="size-4 text-warning" />
          <span className="font-medium">Czeka na decyzję:</span>
          {pending.map((a) => (
            <button key={a.id} type="button" onClick={() => setSelected(a.nodeId)} className="rounded-md bg-surface px-2 py-0.5 text-sm font-medium ring-1 ring-border hover:ring-accent">
              {a.title}
            </button>
          ))}
        </div>
      )}

      {toReview.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-accent-soft px-4 py-2 text-sm" role="status">
          <SearchCheck className="size-4 text-warning" />
          <span className="font-medium">Sprawdź ręcznie:</span>
          {toReview.map((st) => (
            <button key={st.id} type="button" onClick={() => setSelected(st.nodeId)} className="rounded-md bg-surface px-2 py-0.5 text-sm font-medium ring-1 ring-border hover:ring-accent">
              {graph.nodes.find((n) => n.id === st.nodeId)?.label || st.nodeId}
            </button>
          ))}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="relative flex min-h-[340px] flex-1 flex-col">
          <Legend />
          <div className="relative min-h-0 flex-1">
          <ReactFlow<HiveFlowNode>
            nodes={nodes}
            edges={computed.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultEdgeOptions={defaultEdgeOptions}
            onNodesChange={onNodesChange}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            onNodeClick={(_, n) => setSelected(n.id)}
            onPaneClick={() => setSelected(null)}
            fitView
            fitViewOptions={{ padding: 0.25, maxZoom: 1.1 }}
            minZoom={0.2}
            deleteKeyCode={null}
            proOptions={{ hideAttribution: true }}
            className="bg-bg"
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
            <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>
          </div>
        </div>
        <aside className="flex max-h-[55%] min-h-0 flex-col border-t border-border bg-surface lg:max-h-none lg:w-[26rem] lg:border-t-0 lg:border-l">
          <SidePanel detail={detail} nodeId={selected} catalog={catalog} />
        </aside>
      </div>
      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title="Anulować przebieg?"
        description="Działający agenci zostaną zatrzymani, a otwarte bramki zamknięte."
        confirmLabel="Anuluj przebieg"
        danger
        loading={cancel.isPending}
        onConfirm={() =>
          void cancel.mutateAsync({}).then(
            () => setConfirmCancel(false),
            (err: Error) => toast.error('Nie udało się anulować', { description: err.message }),
          )
        }
      />
    </div>
  );
}

/** Why the run started (PLAN §15.1 p.3b) and whether it acts with the owner's authority. */
export function ProvenanceInline({ run, catalog }: { run: RunDetail['run']; catalog: Catalog | undefined }) {
  const p = run.provenance;
  const actor = p?.actorId ? (catalog?.members.find((m) => m.id === p.actorId)?.name ?? catalog?.agents.find((a) => a.id === p.actorId)?.name) : undefined;
  const v = provenanceView(p, { actor });
  return (
    <span className="inline-flex items-center gap-1" title={v.trusted ? AUTHORITY_TEXT.trusted : AUTHORITY_TEXT.untrusted}>
      przyczyna: {v.label}
      {v.detail ? ` (${v.detail})` : ''}
      {!v.trusted && (
        <Badge tone="warning" className="ml-1">
          bez uprawnień właściciela
        </Badge>
      )}
    </span>
  );
}

export const LEGEND_STATUSES: RunStep['status'][] = ['pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'];

/**
 * Status legend as a strip above the canvas (never an overlay — it used to cover nodes); on
 * phones it scrolls sideways instead of wrapping into several lines.
 */
export function Legend() {
  return (
    <div aria-label="Legenda statusów" className="flex shrink-0 gap-x-3 overflow-x-auto border-b border-border bg-surface px-4 py-1.5 text-[11px] whitespace-nowrap text-muted scrollbar-thin sm:flex-wrap sm:gap-y-1 sm:overflow-visible">
      {LEGEND_STATUSES.map((s) => (
        <span key={s} className="inline-flex items-center gap-1">
          <span className={cn('size-2 rounded-full', STEP_STATUS_META[s].dot.replace('animate-pulse', ''))} />
          {STEP_STATUS_META[s].label}
        </span>
      ))}
    </div>
  );
}

type PanelTab = 'step' | 'artifacts' | 'context';

function SidePanel({ detail, nodeId, catalog }: { detail: RunDetail; nodeId: string | null; catalog: Catalog | undefined }) {
  const [tab, setTab] = useState<PanelTab>('step');
  useEffect(() => {
    if (nodeId) setTab('step');
  }, [nodeId]);
  return (
    <>
      <Tabs<PanelTab>
        className="px-2"
        value={tab}
        onChange={setTab}
        items={[
          { id: 'step', label: 'Krok' },
          { id: 'artifacts', label: `Artefakty (${detail.artifacts.length})` },
          { id: 'context', label: 'Kontekst' },
        ]}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-thin">
        {tab === 'step' && (nodeId ? <StepDetails key={nodeId} detail={detail} nodeId={nodeId} catalog={catalog} /> : <p className="text-sm text-muted">Kliknij węzeł na diagramie, aby zobaczyć jego stan, wynik i log.</p>)}
        {tab === 'artifacts' && <ArtifactsTab detail={detail} />}
        {tab === 'context' && <JsonBlock value={detail.run.context} />}
      </div>
    </>
  );
}

function JsonBlock({ value }: { value: unknown }) {
  return <pre className="overflow-x-auto rounded-lg bg-surface-2 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words">{JSON.stringify(value, null, 2)}</pre>;
}

function StepDetails({ detail, nodeId, catalog }: { detail: RunDetail; nodeId: string; catalog: Catalog | undefined }) {
  const node = detail.graph.nodes.find((n) => n.id === nodeId);
  const attempts = detail.run.steps.filter((s) => s.nodeId === nodeId).sort((a, b) => b.attempt - a.attempt);
  const [attemptNo, setAttemptNo] = useState<number | null>(null);
  const step = attempts.find((s) => s.attempt === attemptNo) ?? attempts[0];
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step?.log]);
  if (!node) return <p className="text-sm text-muted">Węzeł nie istnieje w tej wersji workflow.</p>;
  const meta = NODE_KIND_META[node.kind];
  const Icon = meta.icon;
  const status = step ? STEP_STATUS_META[step.status] : STEP_STATUS_META.pending;
  const approval = step ? detail.approvals.filter((a) => a.stepId === step.id).at(-1) : undefined;
  const output = step?.output ?? null;
  const result = output && typeof output['result'] === 'string' ? output['result'] : null;
  const isCurrent = step?.id === attempts[0]?.id;
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg [&>svg]:size-4', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{node.label || meta.label}</div>
          <div className="text-xs text-muted">{meta.label}</div>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      {attempts.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">Próby:</span>
          {attempts.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setAttemptNo(a.attempt)}
              className={cn('rounded-md px-2 py-0.5 font-medium ring-1', a.id === step?.id ? 'bg-accent-soft ring-accent' : 'ring-border hover:bg-surface-2')}
            >
              #{a.attempt} <span className={cn('ml-0.5 inline-block size-1.5 rounded-full align-middle', STEP_STATUS_META[a.status].dot)} />
            </button>
          ))}
        </div>
      )}
      {step && (
        <dl className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <dt className="text-subtle">Start</dt>
            <dd>{formatDateTime(step.startedAt)}</dd>
          </div>
          <div>
            <dt className="text-subtle">Czas</dt>
            <dd>{step.startedAt ? formatDuration(step.startedAt, step.finishedAt) : '—'}</dd>
          </div>
        </dl>
      )}
      {step?.error && <div className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{step.error}</div>}

      {step && isCurrent && step.status === 'needs_review' && detail.run.status !== 'cancelled' && <ReviewBox runId={detail.run.id} nodeId={nodeId} step={step} run={detail.run} />}
      {node.kind === 'approval' && approval && <ApprovalBox detail={detail} approval={approval} catalog={catalog} canDecide={isCurrent && approval.status === 'pending'} />}
      {(node.kind === 'agent' || node.kind === 'action') && step && isCurrent && step.status === 'failed' && detail.run.status !== 'cancelled' && detail.run.status !== 'succeeded' && (
        <ManualResultBox runId={detail.run.id} nodeId={nodeId} hasArtifact={Boolean(node.config['artifact'])} />
      )}
      {/* PLAN §5a: an agent step that failed (e.g. exhausted Claude limits) can run on a teammate's account */}
      {node.kind === 'agent' && step && isCurrent && step.status === 'failed' && !node.config['remoteAgent'] && !node.config['remoteAgentId'] && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-sm">
          <span className="text-muted">Agent nie ruszył (np. wyczerpany limit)? Zleć ten krok osobie z wolnym limitem.</span>
          <HandoffButton variant="outline" target={{ kind: 'workflow_step', id: detail.run.id, nodeId, title: `${detail.run.workflowName ?? 'Workflow'}: ${node.label || nodeId}` }} />
        </div>
      )}
      {node.kind === 'human_task' && step && <HumanTaskBox runId={detail.run.id} nodeId={nodeId} step={step} canComplete={isCurrent && (step.status === 'blocked' || step.status === 'running')} />}

      {result !== null && (
        <section className="space-y-1.5">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-subtle">Wynik</h4>
          <div className="rounded-lg border border-border p-3 text-sm">
            <Markdown>{result || '_(pusty)_'}</Markdown>
          </div>
        </section>
      )}
      {output && node.kind !== 'approval' && (result === null || Object.keys(output).length > 1) && (
        <details className="group" open={result === null}>
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-subtle">Dane wyjściowe</summary>
          <div className="mt-1.5">
            <JsonBlock value={result !== null ? Object.fromEntries(Object.entries(output).filter(([k]) => k !== 'result')) : output} />
          </div>
        </details>
      )}
      {step && Object.keys(step.input).length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-subtle">Wejście (po podstawieniu zmiennych)</summary>
          <div className="mt-1.5">
            <JsonBlock value={step.input} />
          </div>
        </details>
      )}
      <section className="space-y-1.5">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-subtle">Log</h4>
        {step?.log ? (
          <pre ref={logRef} className="max-h-72 overflow-y-auto rounded-lg bg-sidebar p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-sidebar-fg scrollbar-thin">
            {step.log}
          </pre>
        ) : (
          <p className="text-sm text-muted">{step?.status === 'pending' ? 'Krok jeszcze się nie rozpoczął.' : 'Brak wpisów.'}</p>
        )}
      </section>
    </div>
  );
}

function ApprovalBox({ detail, approval, catalog, canDecide }: { detail: RunDetail; approval: Approval; catalog: Catalog | undefined; canDecide: boolean }) {
  const { user, hasRole } = useSession();
  const decide = useDecideGate(detail.run.id);
  const tick = useSetGateCriterion(detail.run.id);
  const refresh = useRefreshGate(detail.run.id);
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const memberName = (id: Id) => catalog?.members.find((m) => m.id === id)?.name ?? 'Użytkownik';
  const have = new Set(detail.artifacts.map((a) => a.name));
  const missing = approval.requiredArtifacts.filter((a) => !have.has(a));
  const isApprover = approval.approverIds.includes(user.id) || (approval.deciderIds ?? []).includes(user.id);
  // v3: the server tells whether (and why not) the viewer may decide — fallback for older servers
  const access = detail.gateAccess?.[approval.id];
  const mayDecide = canDecide && (access ? access.canDecide : (isApprover || hasRole('admin')) && !approval.decisions.some((d) => d.userId === user.id));
  const blockReason = approveBlockReason({ access, missingArtifacts: missing });
  const checklist = approval.checklist ?? [];
  const submit = async (decision: 'approve' | 'reject') => {
    try {
      await decide.mutateAsync({
        nodeId: approval.nodeId,
        decision,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        // approving confirms the criteria ticked on the card (others stay open)
        ...(decision === 'approve' && checklist.length ? { checkedCriteria: checklist.filter((c) => c.checkedBy).map((c) => c.id) } : {}),
      });
      toast.success(decision === 'approve' ? 'Decyzja zapisana' : 'Odrzucono', { description: approval.title });
      if (decision === 'approve') celebrate();
      setComment('');
      setRejecting(false);
    } catch (err) {
      toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message });
    }
  };
  const onTick = (itemId: string, checked: boolean) =>
    void tick.mutateAsync({ nodeId: approval.nodeId, itemId, checked }).catch((err: Error) => toast.error('Nie udało się zapisać kryterium', { description: err.message }));
  return (
    <Card className="space-y-3 p-3">
      <div className="flex items-center gap-2">
        <ShieldCheck className="size-4 text-warning" />
        <span className="font-medium">{approval.title}</span>
        <Badge tone={approval.status === 'approved' ? 'success' : approval.status === 'rejected' ? 'danger' : approval.status === 'pending' ? 'warning' : 'neutral'} className="ml-auto">
          {approval.status === 'approved' ? 'Zatwierdzona' : approval.status === 'rejected' ? 'Odrzucona' : approval.status === 'pending' ? 'Oczekuje' : 'Zamknięta'}
        </Badge>
      </div>
      {approval.criteria && checklist.length === 0 && (
        <div>
          <div className="text-xs font-semibold text-subtle">Kryteria akceptacji</div>
          <p className="mt-1 whitespace-pre-wrap text-sm">{approval.criteria}</p>
        </div>
      )}
      {approval.card ? (
        <GateRulesCard
          card={approval.card}
          status={approval.status}
          checklist={checklist}
          canTick={mayDecide}
          onTick={onTick}
          ticking={tick.isPending}
          {...(hasCiRequirement(approval.card) ? { onRefresh: () => void refresh.mutateAsync({ nodeId: approval.nodeId }).catch((err: Error) => toast.error('Nie udało się odświeżyć', { description: err.message })), refreshing: refresh.isPending } : {})}
        />
      ) : (
        approval.requiredArtifacts.length > 0 && (
          <div>
            <div className="text-xs font-semibold text-subtle">Wymagane artefakty</div>
            <ul className="mt-1 space-y-1">
              {approval.requiredArtifacts.map((a) => (
                <li key={a} className="flex items-center gap-1.5 text-sm">
                  {have.has(a) ? <CheckCircle2 className="size-4 text-success" /> : <XCircle className="size-4 text-danger" />}
                  <span className="font-mono text-[13px]">{a}</span>
                </li>
              ))}
            </ul>
          </div>
        )
      )}
      <div className="text-xs text-muted">
        Zatwierdzają: {approval.approverIds.map(memberName).join(', ') || '—'}
        {approval.mode === 'all' ? ' (wszyscy)' : approval.minApprovals && approval.minApprovals > 1 ? ` (wymagane ${approval.minApprovals})` : ''}
        {(approval.deciderIds ?? []).length > 0 && <> · decydować mogą też: {(approval.deciderIds ?? []).map(memberName).join(', ')}</>}
      </div>
      <AgentOpinions opinions={approval.agentOpinions ?? []} memberName={memberName} />
      {approval.decisions.length > 0 && (
        <ul className="space-y-1.5 border-t border-border pt-2">
          {approval.decisions.map((d, i) => (
            <li key={i} className="text-sm">
              <span className={cn('font-medium', d.decision === 'approve' ? 'text-success' : 'text-danger')}>{d.decision === 'approve' ? 'Zatwierdził(a)' : 'Odrzucił(a)'}</span> {memberName(d.userId)}{' '}
              <span className="text-xs text-subtle">{formatDateTime(d.at)}</span>
              {approval.card && d.decision === 'approve' && approval.status === 'pending' && !approval.card.countedApproverIds.includes(d.userId) && (
                <span className="ml-1 text-xs text-warning">(nie liczy się — autor pracy przy niezależnym review)</span>
              )}
              {d.comment && <p className="mt-0.5 whitespace-pre-wrap text-muted">„{d.comment}”</p>}
            </li>
          ))}
        </ul>
      )}
      {mayDecide && (
        <div className="space-y-2 border-t border-border pt-3">
          <Textarea
            aria-label="Komentarz"
            rows={rejecting ? 3 : 2}
            placeholder={rejecting ? 'Co trzeba poprawić? (wymagane)' : 'Komentarz (opcjonalnie)'}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          {blockReason && <p className="text-xs text-danger">{blockReason}</p>}
          {!blockReason && approval.card && !approval.card.satisfied && (
            <p className="text-xs text-muted">Twoja akceptacja zostanie zapisana. Bramka przepuści przebieg, gdy wszystkie wymagania na karcie będą spełnione.</p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {rejecting ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
                  Wróć
                </Button>
                <Button size="sm" variant="danger" disabled={!comment.trim()} loading={decide.isPending} onClick={() => void submit('reject')}>
                  Odrzuć
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="outline" icon={<XCircle className="size-4" />} onClick={() => setRejecting(true)}>
                  Odrzuć…
                </Button>
                <Button size="sm" variant="primary" icon={<CheckCircle2 className="size-4" />} disabled={!!blockReason} loading={decide.isPending} onClick={() => void submit('approve')}>
                  Zatwierdź
                </Button>
              </>
            )}
          </div>
        </div>
      )}
      {canDecide && !mayDecide && approval.status === 'pending' && <p className="text-xs text-muted">{access?.reason ?? 'Nie jesteś osobą zatwierdzającą tę bramkę.'}</p>}
    </Card>
  );
}

/**
 * „Sprawdź ręcznie”: the step's effect is uncertain (e.g. the server restarted during an
 * integration call that the app cannot verify). A person checks the external system and decides.
 */
export function ReviewBox({ runId, nodeId, step, run }: { runId: Id; nodeId: string; step: RunStep; run: RunDetail['run'] }) {
  const { user, hasRole } = useSession();
  const review = useReviewStep(runId);
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const mayDecide = hasRole('admin') || (run.startedBy.kind === 'user' && run.startedBy.id === user.id);
  const submit = async (decision: 'accept' | 'retry' | 'reject') => {
    try {
      await review.mutateAsync({ nodeId, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      toast.success(decision === 'accept' ? 'Oznaczono jako wykonane' : decision === 'retry' ? 'Ponawiam krok' : 'Krok odrzucony');
      setComment('');
      setRejecting(false);
    } catch (err) {
      toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message });
    }
  };
  return (
    <Card className="space-y-3 border-status-blocked p-3" data-testid="review-box">
      <div className="flex items-center gap-2">
        <SearchCheck className="size-4 text-warning" />
        <span className="font-medium">Sprawdź ręcznie</span>
      </div>
      {step.review?.reason && <p className="text-sm whitespace-pre-wrap">{step.review.reason}</p>}
      {step.idempotencyKey && (
        <p className="text-xs text-muted">
          Klucz idempotencji: <code className="font-mono break-all">{step.idempotencyKey}</code> — integracja oznacza nim swoje komentarze i zmiany.
        </p>
      )}
      {mayDecide ? (
        <div className="space-y-2 border-t border-border pt-3">
          <Textarea aria-label="Komentarz" rows={2} placeholder={rejecting ? 'Dlaczego odrzucasz? (wymagane)' : 'Co sprawdzono? (opcjonalnie)'} value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            {rejecting ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
                  Wróć
                </Button>
                <Button size="sm" variant="danger" disabled={!comment.trim()} loading={review.isPending} onClick={() => void submit('reject')}>
                  Odrzuć krok
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(true)}>
                  Odrzuć…
                </Button>
                <Button size="sm" variant="outline" icon={<RotateCcw className="size-4" />} loading={review.isPending} onClick={() => void submit('retry')}>
                  Ponów
                </Button>
                <Button size="sm" variant="primary" icon={<CheckCircle2 className="size-4" />} loading={review.isPending} onClick={() => void submit('accept')}>
                  Oznacz jako wykonane
                </Button>
              </>
            )}
          </div>
          <p className="text-xs text-muted">„Ponów” uruchomi krok jeszcze raz z tym samym kluczem — jeśli efekt jednak istnieje, integracja go rozpozna i nie powtórzy.</p>
        </div>
      ) : (
        <p className="text-xs text-muted">Decyzję podejmuje osoba uruchamiająca przebieg albo administrator.</p>
      )}
    </Card>
  );
}

/** Human override of a failed agent/action step: paste the result and let the run continue. */
function ManualResultBox({ runId, nodeId, hasArtifact }: { runId: Id; nodeId: string; hasArtifact: boolean }) {
  const complete = useCompleteHumanTask(runId);
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState('');
  const [comment, setComment] = useState('');
  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-sm">
        <span className="text-muted">Możesz uzupełnić wynik ręcznie i kontynuować przebieg.</span>
        <Button size="sm" variant="outline" icon={<Pencil className="size-4" />} onClick={() => setOpen(true)}>
          Uzupełnij ręcznie
        </Button>
      </div>
    );
  }
  const submit = async () => {
    try {
      await complete.mutateAsync({ nodeId, output, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      toast.success('Krok uzupełniony', { description: 'Przebieg jest kontynuowany.' });
      setOpen(false);
      setOutput('');
    } catch (err) {
      toast.error('Nie udało się uzupełnić kroku', { description: (err as Error).message });
    }
  };
  return (
    <Card className="space-y-2 p-3">
      <div className="text-sm font-medium">Wynik kroku (markdown)</div>
      <Textarea aria-label="Wynik kroku" rows={8} value={output} onChange={(e) => setOutput(e.target.value)} placeholder="Np. treść PRD lub planu…" />
      {hasArtifact && <p className="text-xs text-muted">Tekst zostanie zapisany jako artefakt tego kroku (w Wiedzy).</p>}
      <Input aria-label="Komentarz" placeholder="Komentarz (opcjonalnie)" value={comment} onChange={(e) => setComment(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Anuluj
        </Button>
        <Button size="sm" variant="primary" icon={<CheckCircle2 className="size-4" />} disabled={!output.trim()} loading={complete.isPending} onClick={() => void submit()}>
          Zapisz i kontynuuj
        </Button>
      </div>
    </Card>
  );
}

function HumanTaskBox({ runId, nodeId, step, canComplete }: { runId: Id; nodeId: string; step: RunStep; canComplete: boolean }) {
  const complete = useCompleteHumanTask(runId);
  const [comment, setComment] = useState('');
  const output = step.output ?? {};
  const taskNumber = typeof output['taskNumber'] === 'number' ? output['taskNumber'] : null;
  const taskId = typeof output['taskId'] === 'string' ? output['taskId'] : null;
  return (
    <Card className="space-y-3 p-3">
      <div className="flex items-center gap-2">
        <ClipboardCheck className="size-4 text-success" />
        <span className="font-medium">{typeof output['title'] === 'string' ? output['title'] : 'Zadanie dla człowieka'}</span>
      </div>
      {taskNumber !== null && taskId ? (
        <Link to="/tasks/$taskId" params={{ taskId }} className="inline-flex items-center gap-1 text-sm text-info hover:underline">
          Zadanie #{taskNumber} na tablicy <ExternalLink className="size-3.5" />
        </Link>
      ) : (
        <p className="text-sm text-muted">Krok nie utworzył zadania na tablicy — oznacz go ręcznie po wykonaniu.</p>
      )}
      {canComplete && (
        <div className="space-y-2 border-t border-border pt-3">
          <Input aria-label="Komentarz" placeholder="Komentarz (opcjonalnie)" value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={complete.isPending}
              onClick={() => void complete.mutateAsync({ nodeId, failed: true, ...(comment.trim() ? { comment: comment.trim() } : {}) }).catch((err: Error) => toast.error('Błąd', { description: err.message }))}
            >
              Nie da się wykonać
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<CheckCircle2 className="size-4" />}
              loading={complete.isPending}
              onClick={() => void complete.mutateAsync({ nodeId, ...(comment.trim() ? { comment: comment.trim() } : {}) }).catch((err: Error) => toast.error('Błąd', { description: err.message }))}
            >
              Oznacz jako wykonane
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function ArtifactsTab({ detail }: { detail: RunDetail }) {
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<Artifact | null>(null);
  return (
    <div className="space-y-3">
      {detail.artifacts.length === 0 && <p className="text-sm text-muted">Kroki nie zapisały jeszcze żadnych artefaktów.</p>}
      <ul className="space-y-2">
        {detail.artifacts.map((a) => (
          <li key={a.id} className="flex items-center gap-2 rounded-lg border border-border p-2.5">
            <FileText className="size-4 shrink-0 text-muted" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{a.title}</div>
              <div className="font-mono text-[11px] text-subtle">
                {a.name}
                {a.nodeId ? ` · ${detail.graph.nodes.find((n) => n.id === a.nodeId)?.label ?? a.nodeId}` : ''}
              </div>
            </div>
            {a.docId ? (
              <Link to="/knowledge/doc/$docId" params={{ docId: a.docId }} className="text-sm text-info hover:underline">
                Otwórz
              </Link>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setPreview(a)}>
                Podgląd
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
        Dodaj artefakt
      </Button>
      <AddArtifactDialog runId={detail.run.id} open={adding} onClose={() => setAdding(false)} />
      <Dialog open={!!preview} onClose={() => setPreview(null)} title={preview?.title ?? ''} size="lg">
        {preview?.body && <Markdown>{preview.body}</Markdown>}
      </Dialog>
    </div>
  );
}

function AddArtifactDialog({ runId, open, onClose }: { runId: Id; open: boolean; onClose: () => void }) {
  const add = useAddArtifact(runId);
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const submit = async () => {
    try {
      await add.mutateAsync({ name: name.trim(), ...(title.trim() ? { title: title.trim() } : {}), body });
      toast.success('Dodano artefakt');
      setName('');
      setTitle('');
      setBody('');
      onClose();
    } catch (err) {
      toast.error('Nie udało się dodać artefaktu', { description: (err as Error).message });
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Dodaj artefakt"
      description="Dokument zostanie zapisany w wiedzy i powiązany z przebiegiem (np. wymagany przez bramkę)."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" disabled={!name.trim() || !body.trim()} loading={add.isPending} onClick={() => void submit()}>
            Dodaj
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nazwa" help="np. spec — tak jak w wymaganiach bramki">
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} data-autofocus />}
          </Field>
          <Field label="Tytuł">{(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} />}</Field>
        </div>
        <Field label="Treść (markdown)">{(p) => <Textarea {...p} rows={10} value={body} onChange={(e) => setBody(e.target.value)} className="font-mono text-[13px]" />}</Field>
      </div>
    </Dialog>
  );
}
